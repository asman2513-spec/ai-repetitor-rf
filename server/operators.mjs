import { randomUUID } from "node:crypto";
import { AccountError } from "./accounts.mjs";
import { sameSecret } from "./billing.mjs";
import { transaction } from "./database.mjs";

export function createOperators({ demand, db, env, accounts, payments, now, spend }) {
  let operators;
  try { operators = JSON.parse(env.ADMIN_OPERATORS || "[]"); } catch { operators = null; }
  if (!Array.isArray(operators) || operators.some(op =>
    !/^[a-z0-9_-]{1,48}$/i.test(op?.id ?? "") || !["reader","promo","payment"].includes(op.role) ||
    typeof op.token !== "string" || op.token.length < 32 || (op.role !== "reader" &&
      (typeof op.confirm !== "string" || op.confirm.length < 32 || op.confirm === op.token))) ||
    new Set(operators.map(x=>x.id)).size !== operators.length || new Set(operators.map(x=>x.token)).size !== operators.length)
    throw new Error("Проверьте ADMIN_OPERATORS.");
  const sessions = new Map();
  const record = db.prepare("INSERT INTO operator_events VALUES (?,?,?,?,?)");
  const deny = () => { throw new AccountError(403,"Нужна авторизация оператора с подходящей ролью."); };
  return async function handle(path, req, url, body, ip) {
    const header = req.headers.authorization || "";
    const at = now();
    for (const [id,entry] of sessions) if (entry.until <= at) sessions.delete(id);
    if (path === "/api/admin/session" && req.method === "POST") {
      const operator = operators.find(op => sameSecret(header,"Bearer "+op.token));
      if (!operator) { accounts.audit("admin_auth_failure",ip); deny(); }
      const id = randomUUID();
      sessions.set("Bearer "+id,{ operator, ip, until: at+300000 });
      record.run(randomUUID(),operator.id,"login","",at);
      return { session:id };
    }
    const session = sessions.get(header);
    if (!session || session.ip !== ip) deny();
    const op = session.operator;
    if (req.method==="GET" && path==="/api/admin/demand") {
      if (op.role==="payment") deny();
      return demand.report(url.searchParams.get("csv"));
    }
    if (req.method === "GET" && path === "/api/admin/promos") {
      if (op.role === "payment") deny();
      const page = Math.max(0, Math.min(10000, Number.parseInt(url.searchParams.get("page"),10) || 0));
      return {
        daily: spend.summary(),
        costs: db.prepare(`SELECT engine,operation,SUM(requests) requests,SUM(input) input,SUM(output) output,
          SUM(estimated) estimated,SUM(units) units,COUNT(DISTINCT lesson) lessons FROM lesson_cost GROUP BY engine,operation`).all(),
        codes: db.prepare(`SELECT id, redeem_until, duration_days, max_activations, disabled, discount_percent
          FROM promo_codes ORDER BY created_at DESC,id LIMIT 100 OFFSET ?`).all(page*100),
        activations: db.prepare(`SELECT promo_id,user_id,activated_at,access_until FROM promo_activations
          ORDER BY activated_at DESC,promo_id,user_id LIMIT 100 OFFSET ?`).all(page*100),
      };
    }
    const payment = /^\/api\/admin\/payments\/(refund|cancel|reconcile)$/.exec(path);
    if (req.method !== "POST" || op.role !== (payment ? "payment":"promo") ||
        typeof body?.confirm !== "string" || !sameSecret(op.confirm,body.confirm)) deny();
    const id = body.operation;
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new AccountError(400,"Укажите номер операции.");
    if (payment) {
      const order = String(body.order ?? "").slice(0,64);
      const event = db.prepare("SELECT * FROM operator_events WHERE operation=?").get(id);
      if (event && (event.resource !== order || event.actor !== op.id || event.action !== path))
        throw new AccountError(409,"Номер операции занят.");
      if (!event) record.run(id,op.id,path,order,at);
      return payments.manage(order,payment[1]);
    }
    return transaction(db, () => {
      if (db.prepare("SELECT 1 FROM operator_events WHERE operation=?").get(id))
        throw new AccountError(409,"Операция уже выполнена. Проверьте список кодов.");
      if (path === "/api/admin/promos/disable") {
        if (!db.prepare("UPDATE promo_codes SET disabled=1 WHERE id=?").run(String(body.id)).changes)
          throw new AccountError(404,"Код не найден.");
        record.run(id,op.id,path,body.id,at);
        return {ok:true};
      }
      if (path !== "/api/admin/promos" || !["free","days","discount"].includes(body.kind) ||
          (body.kind === "days" && body.days == null) || (body.kind === "discount" && !body.percent))
        throw new AccountError(400,"Проверьте тип промокода.");
      const result = accounts.createPromo(body.days ?? null,body.validDays,body.limit,body.kind === "discount" ? body.percent : 0);
      record.run(id,op.id,path,result.id,at);
      return result;
    });
  };
}

import { openSync,closeSync,writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanLogin, createAccounts } from "./accounts.mjs";
import { loadSalt, bindSalt } from "./billing.mjs";
import { openDatabase } from "./database.mjs";

const usage = "Команды: contact-code <email|телефон> | reset-code <email|телефон> | promo create <forever|дни доступа> <дни активации> <число активаций> | stats | users | paid | events";
function integer(value, upper) {
  const n = Number(value);
  if (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(n) || n < 1 || n > upper) throw new Error(usage);
  return n;
}

export function runAdmin(args, env) {
  const [command, action, accessDays, validDays, activationLimit] = args;
  const promo = command === "promo" && action === "create" && args.length === 5;
  const reset = ["reset-code","contact-code"].includes(command) && args.length === 2 && cleanLogin(action);
  if (!reset && !promo && (args.length !== 1 || !["stats", "users", "paid", "events"].includes(command))) throw new Error(usage);
  const days = promo && accessDays !== "forever" ? integer(accessDays, 36500) : null;
  const daysToRedeem = promo ? integer(validDays, 36500) : null;
  const maxActivations = promo ? integer(activationLimit, 1_000_000) : null;
  const dataDir = env.DATA_DIR || fileURLToPath(new URL("./data", import.meta.url));
  const salt = loadSalt(env, dataDir);
  const db = openDatabase(path.join(dataDir, "ledger.sqlite"));
  try {
    bindSalt(db, salt);
    if (reset) {
      if (!/^[a-z0-9_-]{1,48}$/i.test(env.RECOVERY_OPERATOR ?? "") || !/^[a-z0-9_-]{6,64}$/i.test(env.RECOVERY_CHECK ?? ""))
        throw new Error("Нужны оператор восстановления и номер завершённой проверки личности.");
      const accounts = createAccounts(db, salt, env);
      const user = db.prepare("SELECT id FROM users WHERE login=?").get(reset);
      if (!user || (command === "contact-code" && accounts.verified(user.id)))
        throw new Error("Проверьте контакт и его статус.");
      const challenge = command === "contact-code" ? {code:accounts.contactCode(user.id,reset)} : accounts.issueReset(reset);
      if (!challenge) throw new Error("Аккаунт не найден.");
      db.prepare("INSERT INTO operator_events VALUES(?,?,?,?,?)").run(randomUUID(),env.RECOVERY_OPERATOR,command,env.RECOVERY_CHECK,Date.now());
      return { code: challenge.code, validMinutes: 15 };
    }
    if (promo) return createAccounts(db, salt, env).createPromo(days, daysToRedeem, maxActivations);
    if (command === "events") {
      return db.prepare("SELECT kind, subject, last_at AS lastAt, count FROM security_events ORDER BY last_at DESC LIMIT 200").all();
    }
    if (command === "paid") {
      return db.prepare(`SELECT u.login, s.id, s.status, s.paid_at AS paidAt, s.starts_at AS startsAt, s.ends_at AS endsAt
        FROM subscriptions s JOIN users u ON s.user_id = u.id WHERE s.paid_at IS NOT NULL ORDER BY s.paid_at DESC LIMIT 200`).all();
    }
    if (command === "users") {
      const accounts = createAccounts(db, salt, env);
      return db.prepare(`SELECT u.id, u.login, u.created_at AS createdAt,
        (SELECT COUNT(*) FROM students s WHERE s.user_id = u.id) AS students,
        (SELECT COALESCE(SUM(d.active_ms), 0) FROM study_days d JOIN students s ON d.student_id = s.id WHERE s.user_id = u.id) AS activeMs
        FROM users u ORDER BY u.created_at DESC LIMIT 200`).all().map((user) => ({ ...user, access: accounts.entitlement(user.id) }));
    }
    return db.prepare(`SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM students) AS students,
      (SELECT COUNT(DISTINCT user_id) FROM subscriptions WHERE paid_at IS NOT NULL) AS payingUsers,
      (SELECT COUNT(*) FROM promo_codes) AS promoCodes, (SELECT COUNT(*) FROM promo_activations) AS promoActivations,
      (SELECT COALESCE(SUM(active_ms), 0) FROM study_days) AS activeMs`).get();
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) try {
  process.umask(0o077);
  const sensitive = ["contact-code","reset-code","promo"].includes(process.argv[2]);
  if (sensitive && !process.env.ADMIN_OUTPUT_FILE) throw new Error("Задайте закрытый файл ADMIN_OUTPUT_FILE.");
  const fd = sensitive ? openSync(process.env.ADMIN_OUTPUT_FILE,"wx",0o600) : undefined;
  try {
    const result = JSON.stringify(runAdmin(process.argv.slice(2), process.env), null, 2);
    if (fd !== undefined) writeFileSync(fd,result,{flush:true});
    else console.log(result);
  } finally { if (fd !== undefined) closeSync(fd); }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

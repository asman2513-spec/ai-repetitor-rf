import { randomUUID, createHash } from "node:crypto";
import { AccountError, DAY } from "./accounts.mjs";
import { transaction } from "./database.mjs";

const validId = id => typeof id === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(id);
const amount = order => ({ value: (order.amount / 100).toFixed(2), currency: "RUB" });
const owner = order => createHash("sha256").update(order.id + "/" + order.family).digest("hex");
const matches = (sum, order) => sum?.currency === "RUB" && sum.value === amount(order).value;
const mismatch = () => { throw new AccountError(502, "Не удалось подтвердить реквизиты платежа."); };
function addMonths(start, count) {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCMonth(end.getUTCMonth() + count, 1);
  const last = new Date(end);
  last.setUTCMonth(last.getUTCMonth()+1,0);
  end.setUTCDate(Math.min(day,last.getUTCDate()));
  return end.getTime();
}

export function createPayments({ db, env, enabled, plans, accounts, fetchImpl, now }) {
  const simulate = env.BILLING_SIMULATION === "true" && env.NODE_ENV !== "production";
  // External transport is injectable only by contract tests.
  const available = simulate || Boolean(fetchImpl && enabled && env.YOOKASSA_ENABLED === "true");
  const test = simulate || env.YOOKASSA_LIVE !== "true";
  const secret = env.YOOKASSA_SECRET_KEY || "";
  const shop = simulate ? "simulation" : env.YOOKASSA_SHOP_ID;
  const back = URL.parse(env.YOOKASSA_RETURN_URL || "");
  if (available && !simulate && (!/^\d{1,20}$/.test(shop ?? "") || !secret.startsWith(test ? "test_" : "live_") ||
      back?.protocol !== "https:" || back.username || back.password || back.hash || back.search))
    throw new Error("Проверьте режим и настройки ЮKassa.");
  const byId = db.prepare("SELECT * FROM payment_orders WHERE id=?");
  const byProvider = db.prepare("SELECT * FROM payment_orders WHERE provider=?");
  const byKey = db.prepare("SELECT * FROM payment_orders WHERE family=? AND operation=?");
  function check() {
    if (!available) throw new AccountError(503, "Оплата выключена.");
  }
  function find(id, family) {
    check();
    const row = validId(id) && byId.get(id);
    if (!row || (family && row.family !== family) || row.shop !== shop || Boolean(row.test) !== test)
      throw new AccountError(404, "Заказ не найден.");
    return row;
  }
  async function api(path, key, payload) {
    check();
    if (simulate) throw new AccountError(409,"Недоступно в симуляции.");
    try {
      const result = await fetchImpl("https://api.yookassa.ru/v3/" + path, {
        method: key ? "POST" : "GET", signal: AbortSignal.timeout(10000), redirect: "error",
        headers: { Authorization: "Basic " + Buffer.from(shop + ":" + secret).toString("base64"),
          ...(key ? { "Idempotence-Key": key, "Content-Type": "application/json" } : {}) },
        body: payload && JSON.stringify(payload),
      });
      if (!result.ok) throw new Error();
      return await result.json();
    } catch { throw new AccountError(502, "Статус ЮKassa неизвестен. Повторите проверку этого заказа."); }
  }
  function verify(order, payment) {
    if (!validId(payment?.id) || (order.provider && payment.id !== order.provider) ||
        payment.metadata?.order !== order.id || payment.metadata?.owner !== owner(order) ||
        payment.recipient?.account_id !== shop || payment.test !== test || !matches(payment.amount,order) ||
        !["pending","waiting_for_capture","succeeded","canceled"].includes(payment.status) ||
        (payment.status === "succeeded" && payment.paid !== true)) mismatch();
  }

  // Notifications are hints only. Re-read the payment through authenticated GET.
  async function reconcile(order, refundId) {
    if (!order.provider) throw new AccountError(409,"Повторите создание с тем же номером операции.");
    const payment = simulate ? { id:order.provider, metadata:{order:order.id,owner:owner(order)},
      recipient:{account_id:shop}, test:true, amount:amount(order), paid:true, status:"succeeded" }
      : await api("payments/" + order.provider);
    verify(order, payment);
    let refunded = matches(payment.refunded_amount, order);
    if (refundId) {
      if (!validId(refundId)) mismatch();
      const refund = await api("refunds/" + refundId);
      if (refund.id !== refundId || refund.payment_id !== order.provider || !matches(refund.amount,order)) mismatch();
      refunded ||= refund.status === "succeeded";
    }
    const state = transaction(db, () => {
      const latest = find(order.id);
      if (["refunded","canceled"].includes(latest.state)) return latest.state;
      const state = refunded ? "refunded" : payment.status;
      if (latest.state === "succeeded" && !refunded) return latest.state;
      if (state === "succeeded") {
        const at = now();
        const previous = db.prepare("SELECT MAX(ends_at) end FROM subscriptions WHERE user_id=? AND status='paid' AND paid_at<=?")
          .get(order.family, at);
        const start = Math.max(at,previous.end ?? 0);
        db.prepare(`INSERT INTO subscriptions(user_id,status,starts_at,ends_at,paid_at,plan_id,order_id)
          VALUES (?,'paid',?,?,?,?,?)`).run(order.family,start,addMonths(start,order.months),at,order.plan,order.id);
      } else if (refunded) {
        db.prepare("UPDATE subscriptions SET status='cancelled' WHERE order_id=?").run(order.id);
      }
      db.prepare("UPDATE payment_orders SET state=?, refund=COALESCE(?,refund) WHERE id=?")
        .run(state,refundId ?? null,order.id);
      return state;
    });
    let confirmation;
    if (state === "pending" && payment.confirmation?.confirmation_url) {
      const link = URL.parse(payment.confirmation.confirmation_url);
      if (link?.protocol !== "https:" || link.username || link.password || link.port ||
          !/^(?:[a-z0-9-]+\.)*yookassa\.ru$/.test(link.hostname)) mismatch();
      confirmation = link.href;
    }
    return { order: order.id, state, test, confirmation };
  }
  async function resume(family, id) {
    const order = find(id, family);
    if (order.provider) return reconcile(order, order.refund);
    return checkout(family, { plan: order.plan, operation: order.operation });
  }
  async function checkout(family, {plan,operation}) {
    check();
    const price = plans.find(item => item.id === plan);
    if (!price || !validId(operation)) throw new AccountError(400, "Выберите тариф и укажите номер операции.");
    const order = transaction(db, () => {
      const previous = byKey.get(family,operation);
      if (previous) {
        if (previous.plan !== plan) throw new AccountError(409,"Тариф заказа не совпадает.");
        return find(previous.id,family);
      }
      const discount = accounts.entitlement(family).discountPercent;
      const total = price.rubles * (100-discount);
      if (!Number.isSafeInteger(total) || total < 100) throw new AccountError(422,"Проверьте цену и скидку.");
      const id = randomUUID();
      db.prepare(`INSERT INTO payment_orders(id,family,operation,plan,price_version,months,discount,amount,shop,test,created)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,family,operation,plan,price.version,price.periodMonths,discount,total,shop,+test,now());
      return find(id);
    });
    if (simulate && !order.provider) {
      db.prepare("UPDATE payment_orders SET provider=? WHERE id=?").run("sim-"+order.id,order.id);
      return reconcile(find(order.id));
    }
    if (!order.provider) {
      if (now()-order.created >= DAY) throw new AccountError(409,"Нужна сверка заказа у оператора.");
      const payment = await api("payments",order.id, {
        amount: amount(order), capture:true, description:"Учебная подписка " + price.title,
        confirmation:{ type:"redirect",return_url:back.href },
        metadata:{ order:order.id,owner:owner(order) },
      });
      verify(order,payment);
      db.prepare("UPDATE payment_orders SET provider=? WHERE id=? AND provider IS NULL").run(payment.id,order.id);
      if (find(order.id).provider !== payment.id) mismatch();
    }
    return reconcile(find(order.id));
  }
  async function webhook({event,object}) {
    check();
    if (simulate) return;
    const refund = event === "refund.succeeded";
    if (!refund && !["payment.succeeded","payment.canceled","payment.waiting_for_capture"].includes(event)) return;
    const id = refund ? object?.payment_id : object?.id;
    if (!validId(id)) return;
    let order = byProvider.get(id);
    // A provider can complete creation even when our POST response was lost.
    // Never link a remote id on the strength of the notification alone.
    if (!order && !refund && validId(object?.metadata?.order)) {
      const row = byId.get(object.metadata.order);
      if (!row || row.provider || row.shop !== shop || Boolean(row.test) !== test) return;
      const verified = await api("payments/" + id);
      if (verified.id !== id) mismatch();
      verify(row,verified);
      db.prepare("UPDATE payment_orders SET provider=? WHERE id=? AND provider IS NULL").run(id,row.id);
      order = byProvider.get(id);
    }
    if (order) await reconcile(find(order.id),refund ? object.id : undefined);
  }
  async function manage(id, action) {
    const order = find(id);
    const current = await reconcile(order);
    if (action === "refund" && current.state === "succeeded") {
      const refund = await api("refunds","refund-"+id,{payment_id:order.provider,amount:amount(order)});
      if (!validId(refund.id)) mismatch();
      return reconcile(order,refund.id);
    }
    if (action === "cancel" && current.state === "waiting_for_capture") {
      await api("payments/"+order.provider+"/cancel","cancel-"+id,{});
      return reconcile(order);
    }
    return current;
  }
  return { available, test, checkout, resume, webhook, manage,
    status: (family,id) => { const order = find(id,family); return reconcile(order,order.refund); },
    recent: family => available ? db.prepare("SELECT id,plan,state,amount FROM payment_orders WHERE family=? AND shop=? AND test=? ORDER BY created DESC LIMIT 10").all(family,shop,+test) : [],
  };
}

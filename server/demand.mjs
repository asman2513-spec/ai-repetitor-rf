import { AccountError, cleanLogin } from "./accounts.mjs";
import { transaction } from "./database.mjs";
import { resetMailer } from "./reset-mail.mjs";

const metrics = ["registrations","confirmed_emails","trial_starts","trial_minutes_used","paywall_views","interest_clicks","submitted_requests"];
const fields = ["plan","grade","subjects","frequency","email","contact","comment"];
const invalid = () => { throw new AccountError(400,"Проверьте поля заявки и согласие на связь."); };

function csv(columns, rows) {
  function cell(value) {
    const s = String(value ?? "");
    return '"' + (/^[\s\u0000-\u001f]*[=+@-]/u.test(s) ? "'" : "") + s.replaceAll('"','""') + '"';
  }
  return "\ufeff" + [columns,...rows.map(row=>columns.map(key=>row[key]))]
    .map(row=>row.map(cell).join(",")).join("\r\n");
}

export function createDemand({db,env,plans,now,fetchImpl,billingEnabled}) {
  const enabled = !billingEnabled && env.BILLING_SIMULATION !== "true";
  const bonus = Number(env.REQUEST_BONUS_MINUTES?.trim() || 15);
  if (!Number.isSafeInteger(bonus) || bonus<0 || bonus>1000000) throw new Error("Проверьте REQUEST_BONUS_MINUTES.");
  const mail = resetMailer(env,undefined,true);
  const recipient = cleanLogin(env.OWNER_NOTIFY_EMAIL);
  const {OWNER_TG_BOT_TOKEN:token,OWNER_TG_CHAT_ID:chat_id} = env;
  function notify(text) {
    if (token && chat_id) void Promise.resolve().then(()=>fetchImpl(
      `https://api.telegram.org/bot${token}/sendMessage`, {
        method:"POST", headers:{"Content-Type":"application/json"}, redirect:"error",
        body:JSON.stringify({chat_id,text}), signal:AbortSignal.timeout(8000)
      })).catch(()=>{});
    if (mail && recipient.includes("@")) void Promise.resolve().then(()=>mail(recipient,text)).catch(()=>{});
  }
  function submit(family,email,body) {
    function field(key,max,required=true) {
      const value = body[key] ?? "";
      if (typeof value !== "string" || value.length>max || (required && !value.trim()) || /[\x00-\x1f]/.test(value)) invalid();
      return value.trim();
    }
    if (body?.consent !== true || !plans.some(p=>p.id===body.plan) || !email.includes("@")) invalid();
    const values = [body.plan,field("grade",50),field("subjects",200),field("frequency",100),email,
      field("contact",120,false),field("comment",400,false)];
    const bonusMinutes = transaction(db,()=>{
      const minutes = db.prepare("SELECT 1 FROM subscription_requests WHERE family=?").get(family) ? 0 : bonus;
      db.prepare(`INSERT INTO subscription_requests(family,created,plan,grade,subjects,frequency,email,contact,comment,consent,bonus_minutes)
        VALUES(?,?,?,?,?,?,?,?,?,1,?)`).run(family,now(),...values,minutes);
      return minutes;
    });
    notify(["Хочу подписку",...["Тариф","Класс / возраст","Предметы","Частота","Email","Контакт","Важно"]
      .map((label,i)=>label+": "+values[i])].join("\n"));
    return {ok:true,bonusMinutes};
  }
  function event(name) {
    if (!["paywall_views","interest_clicks"].includes(name)) invalid();
    db.prepare("INSERT INTO demand_events(at,event) VALUES(?,?)").run(now(),name);
    return {ok:true};
  }
  function report(kind) {
    const columns = ["created",...fields,"consent","bonus_minutes"];
    const requests = db.prepare(`SELECT datetime(created/1000,'unixepoch') created,${columns.slice(1).join(",")}
      FROM subscription_requests ORDER BY id DESC LIMIT ?`).all(kind==="requests" ? -1 : 50);
    if (kind==="requests") return {csv:csv(columns,requests)};
    const keys = [...metrics,...plans.map(p=>"submitted_requests_"+p.id)];
    const periods = {day:new Map(),week:new Map()};
    for (const row of db.prepare(`SELECT date(at/1000,'unixepoch') day,
      date(at/1000,'unixepoch','-6 days','weekday 1') week,event,plan,sum(amount) n
      FROM demand_events GROUP BY day,week,event,plan ORDER BY day DESC`).iterate()) {
      for (const [period,map] of Object.entries(periods)) {
        const start = row[period];
        if (!map.has(start)) map.set(start,{period,start,...Object.fromEntries(keys.map(k=>[k,0]))});
        const entry = map.get(start);
        entry[row.event]+=row.n;
        if (row.plan) entry["submitted_requests_"+row.plan]+=row.n;
      }
    }
    const day = [...periods.day.values()], week = [...periods.week.values()];
    return kind==="funnel" ? {csv:csv(["period","start",...keys],[...day,...week])} : {day,week,requests};
  }
  return {enabled,submit,event,report};
}

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { transaction } from "./database.mjs";

function setting(value, fallback, min = 0, integer = true) {
  const n = String(value ?? "").trim() ? Number(value) : fallback;
  if (!Number.isFinite(n) || n < min || n > 1e6 || (integer && !Number.isInteger(n)))
    throw new Error("Проверьте параметры тарифа и пробного периода.");
  return n;
}

export function loadPlans(env) {
  return JSON.parse(readFileSync(new URL("./plans.json", import.meta.url))).map(p => {
    const prefix = "PLAN_" + p.id.toUpperCase();
    return { ...p, draft:true, rubles:setting(env[prefix+"_RUBLES"],p.rubles,1),
      lessons:setting(env[prefix+"_LESSONS"],p.lessons,1),
      minutes:setting(env.LESSON_DURATION_MINUTES,40,1),
      daily:setting(env.LESSON_DAILY_LIMIT,p.daily ?? 0) };
  });
}

export function createQuota(db, env, now, {plans = loadPlans(env)} = {}) {
  const trial = Math.round(setting(env.TRIAL_MINUTES,5,0,false)*60000);
  const windowMs = Math.round(setting(env.TRIAL_PERIOD_HOURS,24,0.001,false)*3600000);
  const read = db.prepare("SELECT * FROM lesson_meter WHERE family=? AND period=?");
  const save = db.prepare("INSERT OR REPLACE INTO lesson_meter VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  const grant = db.prepare("SELECT id,bonus_minutes FROM subscription_requests WHERE family=? AND bonus_minutes>0 AND (trial_started IS NULL OR trial_started=?)");
  const count = db.prepare("INSERT INTO demand_events(at,event,amount) VALUES(?,?,?)");
  function inspect(family, access, session) {
    const at = now(), day = Math.floor(at/86400000);
    const unlimited = access.promoActive || access.owner;
    const plan = !unlimited && access.paid && plans.find(p=>p.id===access.plan);
    const period = unlimited ? "unlimited" : plan ? "paid-"+access.starts : "trial";


    let row = read.get(family,period);
    if (!row || (period==="trial" && at >= row.started+windowMs))
      row = {started:at,used:0,until:0,day,daily:0,lessons:0,elapsed:0};
    const extra = period==="trial" && grant.get(family,row.started);
    const block = plan ? plan.minutes*60000 : unlimited ? 2400000 : trial + (extra?.bonus_minutes ?? 0)*60000;
    if (row.day < day) row.daily = 0;
    const active = row.until > at;
    // A short interruption or session refresh must not charge another lesson.
    const newLesson = !active && (!row.lesson || row.elapsed >= block ||
      (plan && at-row.until >= 10*60000));
    const pending = Math.max(0,row.until-at);
    const left = unlimited ? Infinity : plan
      ? Math.max(0,plan.lessons-row.lessons)*block + (newLesson ? 0 : Math.max(0,block-row.elapsed+pending))
      : Math.max(0,block-row.used+pending);
    const reason = !left ? plan ? "month":"trial"
      : !unlimited && session && active && row.session !== session ? "busy"
      : newLesson && plan?.daily && row.daily >= plan.daily ? "day" : "";
    if (session && !reason && !active) {
      if (newLesson) {
        row.lesson = randomUUID();
        row.daily++;
        row.lessons++;
        row.elapsed = 0;
      }
      const slot = Math.min(15000,block-row.elapsed);
      if (period==="trial") {
        if (extra) db.prepare("UPDATE subscription_requests SET trial_started=? WHERE id=? AND trial_started IS NULL").run(row.started,extra.id);
        if (!row.used) count.run(at,"trial_starts",1);
        count.run(at,"trial_minutes_used",slot/60000);
      }
      row.elapsed += slot;
      row.used += slot;
      row.until = at+slot;
      save.run(family,period,row.started,row.used,session,row.lesson,row.until,day,row.daily,row.lessons,row.elapsed);
    }
    const messages = { trial:"Пробное время закончилось.", month:"Уроки по подписке закончились.",
      day:"Дневной лимит уроков исчерпан.", busy:"Урок уже открыт на другом устройстве. Подождите 15 секунд." };
    return {enabled:true, allowed:!reason, locked:!!reason, reason, message:messages[reason],
      plan:plan?.title ?? period, lessonId:row.lesson, usedMs:row.used-Math.max(0,row.until-at),
      remainingMs:unlimited ? undefined : left, remainingLessons:plan ? Math.max(0,plan.lessons-row.lessons) : undefined,
      lessonMs:plan ? block : undefined, slotMs:Math.max(0,row.until-at),
      resetAt:reason==="day" ? (day+1)*86400000 : plan ? access.ends : row.started+windowMs, serverTime:at };
  }
  return {
    view:(family,access)=>inspect(family,access),
    admit:(session,access)=>transaction(db,()=>inspect(session.user_id,access,session.id)),
  };
}

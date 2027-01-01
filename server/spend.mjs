import { transaction } from "./database.mjs";
import { numberEnv } from "./limits.mjs";

export function createSpendGuard(db, env, now, log) {
  const limits = {};
  for (const [kind, suffix] of Object.entries({LLM:"LLM_TOKENS", TTS:"TTS_REQUESTS", STT:"STT_SECONDS"})) {
    const key = "DAILY_MAX_"+suffix;
    const value = env[key];
    limits[kind] = String(value ?? "").trim() ? Number(value) : 0;
    if (!Number.isFinite(limits[kind]) || limits[kind]<0 || (kind!=="STT" && !Number.isSafeInteger(limits[kind]))) throw new Error("Проверьте "+key);
  }
  const today = () => Math.floor(now()/86400000);
  const totals = db.prepare(`SELECT
    COALESCE(SUM(input+output) FILTER (WHERE operation IN ('LESSON','PHOTO','HOMEWORK')),0) LLM,
    COALESCE(SUM(requests) FILTER (WHERE operation='TTS'),0) TTS,
    ROUND(COALESCE(SUM(input) FILTER (WHERE operation='STT'),0),6) STT
    FROM lesson_cost WHERE day=? AND engine NOT IN ('mock','local')`);
  const pending = db.prepare(`SELECT COALESCE(SUM(token_hold),0) held FROM provider_jobs
    WHERE day=? AND state='pending' AND expires>?`);
  const save = db.prepare(`INSERT INTO lesson_cost VALUES (?,?,?,?,1,?,?,?,?)
    ON CONFLICT(day,lesson,engine,operation) DO UPDATE SET requests=requests+1,
    input=input+excluded.input,output=output+excluded.output,estimated=estimated+excluded.estimated,units=units+excluded.units`);
  function record(day, lesson, engine, kind, input, output=0, estimated=false) {
    const units = engine==="mock" ? 0 : (input+output)*numberEnv(env[kind+"_UNIT_PRICE"],1);
    save.run(day,lesson,engine,kind,input,output,+estimated,units);
  }
  function denied(kind) {
    log("daily_spend_guard",{kind,reason:"daily_limit"});
    return false;
  }
  return {
    today, record,
    // Called inside the same BEGIN IMMEDIATE as the provider_jobs reservation.
    allowModel(day) {
      if (!limits.LLM) return true;
      return totals.get(day).LLM + pending.get(day,now()).held < limits.LLM || denied("LLM");
    },
    // Charge before dispatch. A timeout or v3 -> v1 retry may still cost money.
    chargeSpeech(lesson,kind,input) {
      return transaction(db,()=>{
        const day = today();
        const increment = kind==="TTS" ? 1 : input;
        if (limits[kind] && totals.get(day)[kind]+increment > limits[kind]+1e-8) return denied(kind);
        record(day,lesson,"yandex",kind,input);
        return true;
      });
    },
    summary() {
      const day = today(), used = totals.get(day);
      const counters = Object.entries(limits).map(([kind,max])=>{
        const held = kind==="LLM" ? pending.get(day,now()).held : 0;
        return {kind,used:used[kind],max,held,paused:max>0 && used[kind]+held>=max};
      });
      return {resetAt:(day+1)*86400000,counters};
    },
  };
}

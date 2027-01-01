import { randomUUID } from "node:crypto";
import { transaction } from "./database.mjs";
import { isIP } from "node:net";

const MINUTE = 60_000;
const DAY = 86_400_000;

// [per subject/minute, per IP/minute, server/minute, per subject/day, server/day, in flight]
export const DEFAULTS = {
  LESSON: [20, 90, 180, 200, 2000, 8],
  HOMEWORK: [12, 45, 90, 80, 800, 4],
  PHOTO: [4, 15, 30, 15, 150, 2],
  STT: [24, 120, 240, 250, 3000, 8],
  TTS: [24, 120, 240, 250, 3000, 8],
  PARENT: [5, 20, 60],
  LIGHT: [60, 180, 360],
  LOGIN_ENTRY: [20, 20, 80],
  RESET: [5, 20, 60],
  CONTACT: [8, 40, 120],
  AUTH: [5, 20, 80],
  SESSION: [120, 120, 600],
  GATE: [300, 300, 1000],
  PROMO: [5, 20, 80],
  ACTIVITY: [30, 120, 600],
  PROGRAM: [30, 30, 180],
  DEMAND: [40, 100, 500],
  CHECKOUT: [8, 20, 90],
  WEBHOOK: [40, 100, 300],
  ADMIN: [30, 60, 120],
};
const SUFFIXES = [
  "RATE_PER_MIN", "IP_RATE_PER_MIN", "TOTAL_RATE_PER_MIN",
  "DAILY_REQUESTS", "TOTAL_DAILY_REQUESTS", "MAX_IN_FLIGHT",
];

export function numberEnv(value, fallback) {
  const parsed = Number(value);
  return value != null && String(value).trim() !== "" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export function createLimits(db, env, deviceId, now = Date.now) {
  for (const kind of ["LESSON", "HOMEWORK", "PHOTO", "STT", "TTS"]) {
    const price = env[kind + "_UNIT_PRICE"];
    if (price !== undefined && (!numberEnv(price, 0) || Number(price) > Number.MAX_SAFE_INTEGER / 100000))
      throw new Error("Проверьте цену единицы " + kind + ".");
  }
  for (const scope of ["TOTAL","FAMILY","PROFILE"]) {
    const value = env["PROVIDER_" + scope + "_DAILY_UNITS"];
    if (String(value ?? "").trim() && numberEnv(value, -1) < 0) throw new Error("Проверьте лимиты поставщика.");
  }
  const legacyRate = { LESSON: "RATE_PER_MIN", STT: "RATE_PER_MIN", TTS: "RATE_PER_MIN", LIGHT: "RATE_LIGHT_PER_MIN" };
  const config = Object.fromEntries(Object.entries(DEFAULTS).map(([kind, defaults]) => [
    kind,
    defaults.map((value, index) => numberEnv(
      env[`${kind}_${SUFFIXES[index]}`] ??
        (index === 0 && legacyRate[kind] ? env[legacyRate[kind]] : undefined),
      value,
    )),
  ]));
  const totalDaily = numberEnv(env.PROVIDER_TOTAL_DAILY_REQUESTS, 8000);
  const totalInFlight = numberEnv(env.PROVIDER_MAX_IN_FLIGHT, 16);
  const minGap = numberEnv(env.RATE_MIN_GAP_MS, 800);
  const count = db.prepare("SELECT COUNT(*) AS hits, MAX(stamp) AS last FROM request_windows WHERE bucket=? AND stamp>?");
  const hit = db.prepare("INSERT INTO request_windows VALUES (?,?)");
  const sweep = db.prepare("DELETE FROM request_windows WHERE rowid IN (SELECT rowid FROM request_windows WHERE stamp<=? LIMIT 500)");
  const dailyRead = db.prepare("SELECT used FROM provider_daily WHERE day = ? AND bucket = ?");
  const dailySpend = db.prepare(`INSERT INTO provider_daily VALUES (?, ?, 1)
    ON CONFLICT(day, bucket) DO UPDATE SET used = used + 1`);
  const dailyPrune = db.prepare("DELETE FROM provider_daily WHERE rowid IN (SELECT rowid FROM provider_daily WHERE day < ? LIMIT 500)");

  function trustedProxy(peer) {
    if (env.TRUST_LOCAL_PROXY !== "true") return false;
    const extras = String(env.TRUSTED_PROXY_IPS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1", ...extras].includes(peer);
  }

  function clientIp(req) {
    const peer = req.socket.remoteAddress ?? "";
    const realIp = req.headers["x-real-ip"];
    // nginx must overwrite this header. Direct public peers cannot supply their own IP.
    if (trustedProxy(peer) && typeof realIp === "string" && isIP(realIp)) return realIp;
    return peer;
  }

  function allow(kind, subject, req, scope = kind) {
    const at = now();
    const buckets = [scope + ":subject:" + deviceId(subject), scope + ":ip:" + deviceId(clientIp(req)), kind + ":all"];
    const gap = ["LESSON", "STT"].includes(kind) ? minGap : 0;
    return transaction(db, () => {
      sweep.run(at - MINUTE);
      for (const [i, bucket] of buckets.entries()) {
        const { hits,last } = count.get(bucket, at - MINUTE);
        if (hits >= config[kind][i] || (!i && hits && at - last < gap)) return false;
      }
      for (const bucket of buckets) hit.run(bucket, at);
      return true;
    });
  }

  // Units are operator-defined, per token, audio second or synthesized character.
  // An unconfirmed charge retains the full reserve until the UTC day rolls over.
  function reserve(kind, subject, allowModel) {
    if (env.PROVIDERS_ENABLED !== undefined && env.PROVIDERS_ENABLED !== "true") return null;
    const [, , , subjectDaily, serverDaily, maxInFlight] = config[kind];
    const day = Math.floor(now() / DAY);
    const family = deviceId(subject);
    const model = kind === "PHOTO" ? env.VISION_MODEL : kind === "HOMEWORK" ? env.DEEPSEEK_HOMEWORK_MODEL : "";
    const profile = deviceId(JSON.stringify([kind, env.LLM_PROVIDER ?? env.MODEL_PROVIDER, model || env.DEEPSEEK_MODEL, env.GIGACHAT_MODEL, env.YANDEX_GPT_MODEL]));
    const price = numberEnv(env[kind + "_UNIT_PRICE"], 1);
    const maximum = ({ LESSON: 100000, PHOTO: 100000, HOMEWORK: 20000, STT: 30, TTS: 64000 })[kind];
    const bound = price * maximum;
    if (!Number.isSafeInteger(bound)) return null;
    const buckets = [[kind + ":" + family, subjectDaily], [kind, serverDaily], ["all", totalDaily]];
    const id = randomUUID();
    const allowed = transaction(db, () => {
      dailyPrune.run(day);
      db.prepare("DELETE FROM provider_jobs WHERE rowid IN (SELECT rowid FROM provider_jobs WHERE day < ? LIMIT 500)").run(day - 7);
      db.prepare("UPDATE provider_jobs SET state='unknown' WHERE state='pending' AND expires<=?").run(now());
      const jobs = db.prepare("SELECT count(*) n, count(*) FILTER(WHERE kind=?) k FROM provider_jobs WHERE state='pending'").get(kind);
      if (jobs.n >= totalInFlight || jobs.k >= maxInFlight) return false;
      if (!buckets.every(([bucket,limit]) => (dailyRead.get(day,bucket)?.used ?? 0) < limit)) return false;
      const used = db.prepare(`SELECT SUM(units) AS total, SUM(units) FILTER(WHERE family=?) AS family,
        SUM(units) FILTER(WHERE profile=?) AS profile FROM provider_jobs WHERE day=?`).get(family,profile,day);
      for (const scope of ["total","family","profile"]) {
        const limit = numberEnv(env["PROVIDER_" + scope.toUpperCase() + "_DAILY_UNITS"], Number.MAX_SAFE_INTEGER);
        if ((used[scope] ?? 0) + bound > limit) return false;
      }
      if (allowModel && !allowModel(day)) return false;
      for (const [bucket] of buckets) dailySpend.run(day,bucket);
      db.prepare("INSERT INTO provider_jobs(id,day,family,profile,kind,expires,units,state,token_hold) VALUES (?,?,?,?,?,?,?,'pending',?)")
        .run(id, day, family, profile, kind, now()+120000, bound, allowModel ? maximum : 0);
      return true;
    });
    if (!allowed) return null;
    return (calls, usage, retry = false) => {
      const known = Number.isSafeInteger(usage?.input) && Number.isSafeInteger(usage?.output);
      const measured = known ? (usage.input + usage.output) * price : bound;
      const units = !calls ? 0 : Number.isSafeInteger(measured) ? measured : bound;
      const state = !calls ? usage?.cached ? "cache" : "unused" : known ? "measured" : retry ? "retry_unknown" : "unknown";
      db.prepare("UPDATE provider_jobs SET units=?,state=?,input=?,output=?,calls=? WHERE id=?")
        .run(units, state, usage?.input ?? null, usage?.output ?? null, calls ?? 0, id);
    };
  }

  return { allow, reserve, clientIp, trustedProxy,
    cacheHit: kind => dailySpend.run(Math.floor(now() / DAY), kind + ":cache"),
  };
}

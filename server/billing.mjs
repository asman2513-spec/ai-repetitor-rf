import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, statSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openDatabase } from "./database.mjs";

export const DEFAULT_FREE_MS = 10 * 60 * 1000;
const MAX_GAP_MS = 90_000;

export function cleanHwid(value) {
  const text = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(text)) return "";
  return text;
}

export function loadSalt(env, dataDir) {
  const fromEnv = String(env.SERVER_SALT ?? "").trim();
  if (env.NODE_ENV === "production" && fromEnv.length < 32) throw new Error("Требуется стабильный SERVER_SALT длиной от 32 символов.");
  if (fromEnv) return fromEnv;
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, "salt");
  const database = path.join(dataDir, "ledger.sqlite");
  if (!existsSync(file)) {
    if (existsSync(database) && statSync(database).size) throw new Error("Восстановите salt вместе с базой.");
    try {
      writeFileSync(file, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx", flush: true });
    } catch (error) { if (error.code !== "EEXIST") throw error; }
  }
  const saved = readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9]{48,64}$/.test(saved)) throw new Error("Повреждён salt. Восстановите резервную копию.");
  return saved;
}

export function bindSalt(db, salt) {
  const identity = createHmac("sha256", salt).update("server-identity-v1").digest("hex");
  db.prepare("INSERT OR IGNORE INTO server_identity VALUES (1,?)").run(identity);
  if (!sameSecret(db.prepare("SELECT fingerprint FROM server_identity WHERE version=1").get().fingerprint, identity))
    throw new Error("Секрет не соответствует базе данных.");
}

export function readBillingEnabled(env) {
  const value = env.BILLING_ENABLED;
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new Error("BILLING_ENABLED: допустимы только true и false.");
}

export function createLedger(dataFile, salt, options = {}) {
  const billingEnabled = options.billingEnabled === true;
  const freeMs = Number(options.freeMs ?? DEFAULT_FREE_MS);
  const now = options.now ?? (() => Date.now());
  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(dataFile);
  function deviceId(hwid) {
    return createHmac("sha256", salt).update(hwid).digest("hex");
  }

  function read(id, at) {
    const row = db.prepare("SELECT used_ms, window_start, last_seen FROM devices WHERE id = ?").get(id);
    if (!row) return { usedMs: 0, windowStart: at, lastSeen: at, fresh: true };
    let usedMs = Number(row.used_ms);
    let windowStart = Number(row.window_start);
    if (at - windowStart >= 24 * 60 * 60 * 1000) {
      usedMs = 0;
      windowStart = at;
    }
    return { usedMs, windowStart, lastSeen: Number(row.last_seen), fresh: false };
  }

  function write(id, state) {
    db.prepare(
      `INSERT INTO devices (id, used_ms, window_start, last_seen)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET used_ms = excluded.used_ms, window_start = excluded.window_start, last_seen = excluded.last_seen`,
    ).run(id, state.usedMs, state.windowStart, state.lastSeen);
  }

  function view(state) {
    const locked = billingEnabled && state.usedMs >= freeMs;
    return { enabled: billingEnabled, usedMs: state.usedMs, locked, freeMs };
  }

  db.prepare("DELETE FROM devices WHERE last_seen < ?").run(now() - 180 * 24 * 60 * 60 * 1000);

  return {
    deviceId,
    close() { if (ownsDb) db.close(); },
    /** Смотрит учёт. Минуты не двигает: пауза и проверка тарифа не должны «тикать». */
    peek(hwid) {
      const clean = cleanHwid(hwid);
      if (!clean) return null;
      return view(read(deviceId(clean), now()));
    },
    /**
     * Добавляет время по часам сервера с прошлого касания, не больше 90 секунд.
     * Число с клиента не принимается: накрутить или обнулить минуты запросом нельзя.
     */
    touch(hwid) {
      const clean = cleanHwid(hwid);
      if (!clean) return null;
      const at = now();
      const id = deviceId(clean);
      const state = read(id, at);
      if (!state.fresh) {
        const gap = Math.max(0, Math.min(MAX_GAP_MS, at - state.lastSeen));
        state.usedMs += gap;
      }
      state.lastSeen = at;
      write(id, state);
      return view(state);
    },
  };
}

export function sameSecret(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

import { createHmac, randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
import { sameSecret } from "./billing.mjs";

const scryptAsync = promisify(scrypt);

export function createParentAuth(db, secret, env, deviceId, hasProfiles, now = Date.now) {
  const read = db.prepare("SELECT salt, hash FROM parent_credentials WHERE device = ?");
  const insert = db.prepare("INSERT OR IGNORE INTO parent_credentials VALUES (?, ?, ?)");
  const readFailures = db.prepare("SELECT failed, locked_until FROM parent_pin_failures WHERE device = ?");
  const writeFailures = db.prepare(`INSERT INTO parent_pin_failures VALUES (?, ?, ?)
    ON CONFLICT(device) DO UPDATE SET failed = excluded.failed, locked_until = excluded.locked_until`);
  const clearFailures = db.prepare("DELETE FROM parent_pin_failures WHERE device = ?");
  const sign = (value) => createHmac("sha256", secret).update("parent-session:").update(value).digest("base64url");
  const pinHash = async (pin, salt) => (await scryptAsync(pin, `${secret}:${salt}`, 32)).toString("hex");
  const ttl = 10 * 60 * 1000;
  const codes = JSON.parse(env.PROFILE_ENROLLMENT_CODES || "{}");
  if (!codes || typeof codes !== "object" || Array.isArray(codes)) {
    throw new Error("PROFILE_ENROLLMENT_CODES должен быть JSON-объектом.");
  }

  function noteFailure(device) {
    const row = readFailures.get(device) ?? { failed: 0, locked_until: 0 };
    const failed = Number(row.failed) + 1;
    const lockedUntil = failed >= 5 ? now() + Math.min(300_000, 30_000 * 2 ** Math.min(failed - 5, 4)) : 0;
    writeFailures.run(device, failed, lockedUntil);
    if (failed > 5 && lockedUntil > now()) {
      const seconds = Math.ceil((lockedUntil - now()) / 1000);
      return { status: 429, error: `Слишком много попыток. Повторите через ${seconds} с.` };
    }
    return null;
  }

  async function issue(hwid, { pin, setup, enrollmentCode } = {}) {
    if (typeof pin !== "string" || !/^\d{4}$/.test(pin)) return { status: 400, error: "ПИН состоит из четырёх цифр." };
    const device = deviceId(hwid);
    const locked = readFailures.get(device);
    if (locked && Number(locked.locked_until) > now()) {
      const seconds = Math.ceil((Number(locked.locked_until) - now()) / 1000);
      return { status: 429, error: `Слишком много попыток. Повторите через ${seconds} с.` };
    }
    let saved = read.get(device);
    let verified = false;
    if (!saved) {
      const code = Object.hasOwn(codes, hwid) ? codes[hwid] : undefined;
      if ((code !== undefined || hasProfiles(hwid)) &&
          (typeof code !== "string" || code.length < 24 || !sameSecret(code, enrollmentCode ?? ""))) {
        return { status: 409, error: "Для подключения старых профилей нужен код оператора.", enrollmentRequired: true };
      }
      if (setup !== true) return { status: 409, error: "Подтвердите настройку ПИН на этом сервере.", setupRequired: true };
      const salt = randomBytes(16).toString("hex");
      verified = insert.run(device, salt, await pinHash(pin, salt)).changes === 1;
      if (!verified) saved = read.get(device);
    }
    if (!verified && !sameSecret(saved.hash, await pinHash(pin, saved.salt))) {
      return noteFailure(device) ?? { status: 403, error: "Серверный ПИН не подошёл." };
    }
    clearFailures.run(device);
    const expiresAt = now() + ttl;
    const session = `${expiresAt}.${randomBytes(16).toString("hex")}`;
    return { status: 200, token: `${session}.${sign(`${device}.${session}`)}`, expiresAt };
  }

  function allows(hwid, authorization) {
    const match = /^Bearer ((\d{1,16})\.[a-f0-9]{32})\.([\w-]{43})$/.exec(authorization ?? "");
    return Boolean(match && Number(match[2]) > now() &&
      sameSecret(sign(`${deviceId(hwid)}.${match[1]}`), match[3]));
  }

  return { issue, allows };
}

import { createHmac, randomBytes, randomInt, randomUUID, scrypt } from "node:crypto";
import { promisify } from "node:util";
import { readBillingEnabled, sameSecret } from "./billing.mjs";
import { createQuota, loadPlans } from "./quota.mjs";
import { lessonMode } from "./dialogue.mjs";
import { transaction } from "./database.mjs";
import { numberEnv } from "./limits.mjs";

export const DAY = 86_400_000;
const HOUR = 3_600_000;
const MAX_STUDENTS = 40;
const hashPassword = promisify(scrypt);

export class AccountError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function cleanLogin(input) {
  if (typeof input !== "string" || input.length > 254) return "";
  const login = input.trim().toLowerCase();
  if (/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(login)) return login;
  let phone = login.replace(/[\s()-]/g, "");
  if (/^8\d{10}$/.test(phone)) phone = `+7${phone.slice(1)}`;
  if (/^7\d{10}$/.test(phone)) phone = `+${phone}`;
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
}

function accountToken(header) {
  const match = /^Bearer ([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/.exec(header ?? "");
  return match && { id: match[1], raw: `${match[1]}.${match[2]}` };
}

function credential(id) {
  return `${id}.${randomBytes(32).toString("base64url")}`;
}

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function createAccounts(db, salt, env, now = Date.now, billingEnabled = readBillingEnabled(env), plans = loadPlans(env)) {
  const accessMs = Math.max(30, Math.min(900, numberEnv(env.ACCOUNT_ACCESS_SECONDS, 600))) * 1000;
  const rememberMs = Math.min(90, Math.max(1, numberEnv(env.ACCOUNT_REMEMBER_DAYS, 30))) * DAY;
  const sessionMs = Math.max(1, Math.min(24, numberEnv(env.ACCOUNT_SESSION_HOURS, 12))) * HOUR;
  const digest = (kind, value) => createHmac("sha256", salt).update(kind).update("\0").update(value).digest("hex");
  const event = db.prepare(`INSERT INTO security_events VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(hour, kind, subject) DO UPDATE SET last_at = excluded.last_at, count = count + 1`);
  const pruneEvents = db.prepare("DELETE FROM security_events WHERE rowid IN (SELECT rowid FROM security_events WHERE hour < ? LIMIT 500)");
  const findUser = db.prepare("SELECT * FROM users WHERE login = ?");
  const addUser = db.prepare("INSERT INTO users VALUES (?, ?, ?, ?, ?) ON CONFLICT(login) DO NOTHING");
  const readSession = db.prepare("SELECT * FROM account_sessions WHERE id = ?");
  const addSession = db.prepare("INSERT INTO account_sessions VALUES (?, ?, ?, ?, ?, ?, ?)");
  const renewSession = db.prepare(`UPDATE account_sessions SET access_hash = ?, refresh_hash = ?, access_until = ?
    WHERE id = ? AND refresh_hash = ? AND refresh_until > ?`);
  const removeSession = db.prepare("DELETE FROM account_sessions WHERE id = ?");
  const pruneSessions = db.prepare("DELETE FROM account_sessions WHERE rowid IN (SELECT rowid FROM account_sessions WHERE refresh_until <= ? LIMIT 100)");
  const quota = createQuota(db, env, now, {plans});
  const owners = new Set(String(env.UNLIMITED_EMAILS ?? "").toLowerCase().split(",").map(s=>s.trim()).filter(Boolean));
  const ownerLogin = db.prepare("SELECT login FROM users JOIN verified_contacts ON users.id=verified_contacts.user_id WHERE users.id=?");
  const hasPaid = db.prepare(`SELECT plan_id,starts_at,ends_at FROM subscriptions
    WHERE user_id = ? AND status = 'paid' AND paid_at <= ? AND starts_at <= ? AND ends_at > ? ORDER BY plan_id = 'intensive' DESC LIMIT 1`);
  const activePromo = db.prepare(`SELECT access_until FROM promo_activations JOIN promo_codes ON promo_id = id
    WHERE discount_percent = 0 AND user_id = ? AND (access_until IS NULL OR access_until > ?)
    ORDER BY access_until IS NOT NULL, access_until DESC LIMIT 1`);
  const discount = db.prepare(`SELECT MAX(discount_percent) AS percent FROM promo_activations
    JOIN promo_codes ON promo_id = id WHERE user_id = ? AND (access_until IS NULL OR access_until > ?)`);
  const findCode = db.prepare("SELECT * FROM promo_codes WHERE code_hash = ?");
  const usedCode = db.prepare("SELECT 1 FROM promo_activations WHERE promo_id = ? AND user_id = ?");
  const codeUses = db.prepare("SELECT COUNT(*) AS n FROM promo_activations WHERE promo_id = ?");
  const activate = db.prepare("INSERT INTO promo_activations VALUES (?, ?, ?, ?)");
  const allStudents = db.prepare("SELECT * FROM students WHERE user_id = ? ORDER BY name, id");
  const readStudent = db.prepare("SELECT * FROM students WHERE user_id = ? AND id = ?");
  const countStudents = db.prepare("SELECT COUNT(*) AS n FROM students WHERE user_id = ?");
  const addStudent = db.prepare(`INSERT INTO students VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, local_id) DO NOTHING`);
  const byLocalId = db.prepare("SELECT * FROM students WHERE user_id = ? AND local_id = ?");
  const deleteStudent = db.prepare("DELETE FROM students WHERE user_id = ? AND id = ?");
  db.prepare("DELETE FROM password_resets WHERE rowid IN (SELECT rowid FROM password_resets WHERE expires_at <= ? LIMIT 500)").run(now());
  let passwordJobs = 0;
  let lastEventPrune = -1;
  let lastSessionPrune = -1;

  function audit(kind, subject) {
    const at = now();
    const hour = Math.floor(at / HOUR);
    if (hour !== lastEventPrune) {
      pruneEvents.run(hour - 30 * 24);
      lastEventPrune = hour;
    }
    event.run(hour, kind, digest("audit", subject), at);
  }

  function tokens(id, refreshUntil) {
    const accessToken = credential(id);
    const refreshToken = credential(id);
    return { accessToken, refreshToken, expiresAt: Math.min(now() + accessMs, refreshUntil), refreshUntil, issuedAt: now() };
  }

  function issue(userId, studentId = null, until = now() + sessionMs) {
    const at = now();
    const hour = Math.floor(at / HOUR);
    if (hour !== lastSessionPrune) {
      pruneSessions.run(at);
      lastSessionPrune = hour;
    }
    const id = randomUUID();
    const pair = tokens(id, until);
    addSession.run(id, userId, studentId, digest("access", pair.accessToken), digest("refresh", pair.refreshToken), pair.expiresAt, pair.refreshUntil);
    if (!studentId) db.prepare("INSERT INTO parent_access VALUES (?,?,?)").run(id, at, at);
    return pair;
  }

  async function passwordDigest(password, passwordSalt) {
    if (passwordJobs >= 4) throw new AccountError(429, "Слишком много запросов. Повторите позже.");
    passwordJobs += 1;
    try {
      return (await hashPassword(password, Buffer.from(passwordSalt, "hex"), 64, {
        N: 32_768, r: 8, p: 2, maxmem: 64 * 1024 * 1024,
      })).toString("hex");
    } finally {
      passwordJobs -= 1;
    }
  }

  function resetMailCount(login, hour) {
    return Number(db.prepare(`SELECT COALESCE(SUM(count), 0) AS n FROM security_events
      WHERE kind = 'reset_mail' AND subject = ? AND hour >= ?`).get(digest("audit", login), hour - 23).n);
  }

  function resetBlocked(login) {
    const user = findUser.get(login);
    if (!user) return false;
    const at = now();
    const waiting = db.prepare("SELECT requested FROM reset_delivery WHERE user_id=?").get(user.id);
    if (waiting && at - waiting.requested < 60000) return true;
    const existing = db.prepare("SELECT expires_at FROM password_resets WHERE user_id = ?").get(user.id);
    const sentAt = existing ? Number(existing.expires_at) - 15 * 60_000 : 0;
    if (existing && Number(existing.expires_at) > at && at - sentAt < 60_000) return true;
    return resetMailCount(login, Math.floor(at / HOUR)) >= 8;
  }

  const verified = user => !!db.prepare("SELECT 1 FROM verified_contacts WHERE user_id=?").get(user);
  function requireContact(user) {
    if (!verified(user)) throw new AccountError(403, "Сначала подтвердите контакт родителя.");
  }
  function contactTarget(user, login) {
    const target = login ? cleanLogin(login) : db.prepare("SELECT login FROM users WHERE id=?").get(user)?.login;
    if (!target) throw new AccountError(400,"Проверьте адрес.");
    return target;
  }
  function contactCode(user, login) {
    const code = randomInt(100_000_000).toString().padStart(8,"0");
    db.prepare("INSERT OR REPLACE INTO contact_codes VALUES (?,?,?,?,5)")
      .run(user,login,digest("contact",user+code),now()+900000);
    audit("contact_request", user);
    return code;
  }
  function confirmContact(user, code, session) {
    const row = db.prepare("SELECT * FROM contact_codes WHERE user_id=? AND attempts>0 AND expires>?").get(user,now());
    if (!row || typeof code !== "string" || !sameSecret(digest("contact",user+code),row.digest)) {
      db.prepare("UPDATE contact_codes SET attempts=attempts-1 WHERE user_id=? AND attempts>0").run(user);
      throw new AccountError(422,"Код не подошёл или истёк.");
    }
    transaction(db, () => {
      if (!db.prepare("DELETE FROM contact_codes WHERE user_id=? AND digest=?").run(user,row.digest).changes)
        throw new AccountError(409,"Код уже использован.");
      if (!db.prepare("UPDATE OR IGNORE users SET login=? WHERE id=?").run(row.login,user).changes)
        throw new AccountError(409,"Укажите другой адрес.");
      db.prepare("INSERT OR REPLACE INTO verified_contacts VALUES (?,?)").run(user,now());
      db.prepare("DELETE FROM account_sessions WHERE user_id=? AND id<>?").run(user,session);
      db.prepare("DELETE FROM password_resets WHERE user_id=?").run(user);
      db.prepare("DELETE FROM reset_delivery WHERE user_id=?").run(user);
      audit("contact_verified",user);
    });
  }

  function issueReset(login, deferred = false) {
    const user = findUser.get(login);
    if (!user || !verified(user.id)) return null;
    const at = now();
    const code = randomInt(100_000_000).toString().padStart(8, "0");
    const hash = digest("reset", user.id + code);
    db.prepare("INSERT OR REPLACE INTO reset_delivery VALUES (?,?,?)").run(user.id, hash, at);
    audit(deferred ? "reset_mail" : "manual_reset", login);
    const cancel = () => db.prepare("DELETE FROM reset_delivery WHERE user_id=? AND digest=?").run(user.id,hash);
    const activate = () => transaction(db, () => {
      if (!cancel().changes || now()-at >= 900000) return;
      db.prepare("INSERT OR REPLACE INTO password_resets VALUES (?, ?, ?, 5)").run(user.id, hash, at + 15 * 60_000);
    });
    if (!deferred) activate();
    return { code, activate, cancel };
  }

  async function resetPassword(login, code, password) {
    if (typeof password !== "string" || password.length < 10 || Buffer.byteLength(password) > 256) {
      throw new AccountError(400, "Новый пароль должен содержать от 10 символов и занимать до 256 байт.");
    }
    const invalid = () => new AccountError(422, "Код неверен или истёк. Проверьте его или запросите новый.");
    const id = findUser.get(login)?.id;
    const row = id && db.prepare("SELECT * FROM password_resets WHERE user_id = ? AND expires_at > ? AND remaining > 0").get(id, now());
    if (!row) throw invalid();
    if (typeof code !== "string" || !/^\d{8}$/.test(code) || !sameSecret(row.code_hash, digest("reset", id + code))) {
      db.prepare("UPDATE password_resets SET remaining = remaining - 1 WHERE user_id = ? AND code_hash = ? AND remaining > 0").run(id, row.code_hash);
      throw invalid();
    }
    const passwordSalt = randomBytes(16).toString("hex");
    const hash = await passwordDigest(password, passwordSalt);
    transaction(db, () => {
      const used = db.prepare("DELETE FROM password_resets WHERE user_id = ? AND code_hash = ? AND expires_at > ? AND remaining > 0").run(id, row.code_hash, now());
      if (!used.changes) throw invalid();
      db.prepare("DELETE FROM reset_delivery WHERE user_id=?").run(id);
      db.prepare("UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?").run(passwordSalt, hash, id);
      db.prepare("DELETE FROM account_sessions WHERE user_id = ?").run(id);
    });
  }

  async function signIn(mode, input, login, ip) {
    const password = input?.password;
    if (!login || typeof password !== "string" || password.length < 1 || Buffer.byteLength(password) > 256 ||
        (mode === "register" && password.length < 10)) {
      throw new AccountError(400, "Укажите email или телефон, для регистрации нужен пароль от 10 символов.");
    }
    const user = findUser.get(login);
    const passwordSalt = user?.password_salt ?? randomBytes(16).toString("hex");
    const hash = await passwordDigest(password, passwordSalt);
    const until = now() + sessionMs;
    if (mode === "register") {
      const id = randomUUID();
      const result = addUser.run(id, login, passwordSalt, hash, now());
      if (!result.changes) throw new AccountError(409, "Аккаунт уже есть. Войдите с паролем.");
      return issue(id, null, until);
    }
    if (!user || !sameSecret(findUser.get(login)?.password_hash ?? "", hash)) {
      audit("login_failure", login);
      audit("login_failure_ip", ip);
      throw new AccountError(401, "Логин или пароль не подошёл.");
    }
    return issue(user.id, null, until);
  }

  function verify(header, ip, kind = "access") {
    const token = accountToken(header);
    const session = token && readSession.get(token.id);
    if (!session || !sameSecret(digest(kind, token.raw), session[`${kind}_hash`])) {
      if (header) audit("invalid_token", ip);
      throw new AccountError(401, "Войдите в личный кабинет.");
    }
    if (session.refresh_until <= now() || session[`${kind}_until`] <= now()) {
      throw new AccountError(401, "Сессия закончилась. Войдите снова.");
    }
    if (!session.student_id && kind === "access") {
      const row = db.prepare("SELECT * FROM parent_access WHERE session_id=?").get(session.id);
      if (!row || now()-row.last_used > 10*60_000 || now()-row.confirmed > 30*60_000)
        throw new AccountError(401, "Повторите вход с паролем родителя.");
      db.prepare("UPDATE parent_access SET last_used=? WHERE session_id=?").run(now(),session.id);
      session.confirmed = row.confirmed;
    }
    return session;
  }

  function refresh(header, ip, studentOnly = false) {
    const session = verify(header, ip, "refresh");
    if (!session.student_id) {
      if (studentOnly) throw new AccountError(401, "Войдите с паролем родителя.");
      const access = db.prepare("SELECT * FROM parent_access WHERE session_id=?").get(session.id);
      if (!access || now()-access.last_used > 10*60_000 || now()-access.confirmed > 30*60_000)
        throw new AccountError(401,"Повторите вход с паролем родителя.");
    }
    const pair = tokens(session.id, session.refresh_until);
    const result = renewSession.run(digest("access", pair.accessToken), digest("refresh", pair.refreshToken),
      pair.expiresAt, session.id, session.refresh_hash, now());
    if (!result.changes) throw new AccountError(401, "Сессия изменилась. Войдите снова.");
    return { ...pair, role: session.student_id ? "student" : "parent" };
  }

  function entitlement(userId) {
    const at = now();
    const subscription = hasPaid.get(userId, at, at, at);
    const plan = subscription?.plan_id;
    const owner = owners.size > 0 && owners.has(ownerLogin.get(userId)?.login);
    const promo = activePromo.get(userId, at);
    const access = { enabled: billingEnabled, owner, starts:subscription?.starts_at, ends:subscription?.ends_at, plan, paid: Boolean(plan),
      discountPercent: discount.get(userId, at).percent || 0, promoActive: Boolean(promo), promoUntil: promo?.access_until ?? null };
    const billing = quota.view(userId,access);
    return { ...access, allowed: billing.allowed, billing };
  }

  function redeem(userId, rawCode) {
    const code = text(rawCode, 100).toUpperCase();
    return transaction(db, () => {
      const promo = findCode.get(digest("promo", code));
      if (promo && usedCode.get(promo.id, userId)) {
        audit("promo_repeat", userId);
        return { error: "Этот промокод уже активирован.", status: 409 };
      }
      const at = now();
      if (!promo || promo.disabled || promo.redeem_until <= at || codeUses.get(promo.id).n >= promo.max_activations) {
        audit("promo_rejected", userId);
        return { error: "Промокод недействителен или закончился.", status: 422 };
      }
      activate.run(promo.id, userId, at, promo.duration_days === null ? null : at + promo.duration_days * DAY);
      return entitlement(userId);
    });
  }

  function createPromo(days, validDays, maxActivations, discountPercent = 0) {
    const integer = (n, max) => Number.isSafeInteger(n) && n > 0 && n <= max;
    if (!(days === null || integer(days, 36500)) || !integer(validDays, 36500) ||
        !integer(maxActivations, 1000000) || !(discountPercent === 0 || integer(discountPercent, 100))) {
      throw new AccountError(400, "Проверьте срок, скидку и число активаций.");
    }
    const code = randomBytes(16).toString("hex").toUpperCase().match(/.{8}/g).join("-");
    const id = randomUUID();
    const at = now();
    const redeemUntil = at + validDays * DAY;
    db.prepare("INSERT INTO promo_codes (id, code_hash, created_at, redeem_until, max_activations, duration_days, discount_percent) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id, digest("promo", code), at, redeemUntil, maxActivations, days, discountPercent,
    );
    return { id, code, redeemUntil, maxActivations, durationDays: days };
  }

  function studentView(row) {
    return { id: row.id, name: row.name, profileId: row.profile_id, grade: row.grade };
  }

  function student(userId, id) {
    const found = readStudent.get(userId, text(id, 64));
    if (!found) throw new AccountError(404, "Ученик не найден.");
    return found;
  }

  function createStudent(userId, input) {
    const name = text(input?.name, 40);
    let profileId = text(input?.profileId, 40);
    const grade = text(input?.grade, 12);
    const localId = text(input?.localId, 64) || null;
    if (!name || !["preschool", "primary", "middle", "high", "university", "adult", "senior"].includes(profileId)) {
      throw new AccountError(400, "Укажите имя и возрастную группу ученика.");
    }
    const mode = lessonMode({profileId, grade});
    if (mode === "play") profileId = "preschool";
    if (mode === "adult" && !["adult","university","senior"].includes(profileId)) profileId = "adult";
    const existing = localId && byLocalId.get(userId, localId);
    if (existing) return studentView(existing);
    if (countStudents.get(userId).n >= MAX_STUDENTS) throw new AccountError(422, "Достигнут лимит профилей.");
    const id = randomUUID();
    addStudent.run(id, userId, name, profileId, grade, localId);
    return { id, name, profileId, grade };
  }

  function planImport(userId, candidates) {
    const pending = candidates.filter((item) => !byLocalId.get(userId, item.id));
    return {
      pending,
      available: MAX_STUDENTS - countStudents.get(userId).n,
      alreadyImported: candidates.length - pending.length,
    };
  }

  function importStudents(userId, candidates, selection, importPlace) {
    return transaction(db, () => {
      const { pending, available } = planImport(userId, candidates);
      const chosen = selection === undefined ? pending : pending.filter((item) => selection.has(item.id));
      if (chosen.length > available) {
        throw new AccountError(409, `Свободных мест: ${available}. Откройте список переноса заново и выберите учеников.`);
      }
      for (const item of chosen) {
        const student = createStudent(userId, { ...item, profileId: item.profileId || "primary", localId: item.id });
        const last = Array.isArray(item.history) ? item.history.find((entry) => entry?.topicId === item.place?.topicId) : undefined;
        importPlace(student.id, { ...item.place, level: item.place?.level ?? "confident", title: last?.title, note: last?.note });
      }
      return { students: allStudents.all(userId).map(studentView), transferred: chosen.length, skipped: candidates.length - chosen.length };
    });
  }

  return {
    admit: session => quota.admit(session, entitlement(session.user_id)),
    requireFresh(session) {
      if (session.confirmed == null || now() - session.confirmed > 300000)
        throw new AccountError(403, "Выйдите и войдите повторно для подтверждения операции.");
    },
    signIn, issueReset, resetBlocked, challengeLogin: user => db.prepare("SELECT login FROM contact_codes WHERE user_id=?").get(user)?.login ?? contactTarget(user), contactCode, confirmContact, contactTarget, verified, requireContact, resetPassword, verify, refresh, entitlement, redeem, createPromo, issue, audit, student, studentView, planImport, importStudents,
    createStudent: (userId, input) => transaction(db, () => createStudent(userId, input)),
    switchToStudent: (parent, id) => transaction(db, () => {
      const child = issue(parent.user_id, id, now()+rememberMs);
      removeSession.run(parent.id);
      return child;
    }),
    logout: (id) => removeSession.run(id),
    students: (id) => allStudents.all(id).map(studentView),
    deleteStudent: (userId, id) => deleteStudent.run(userId, student(userId, id).id),
  };
}

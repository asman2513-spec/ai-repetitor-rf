import { parseJson } from "./contracts.mjs";
import { AccountError, cleanLogin } from "./accounts.mjs";
import { cleanHwid } from "./billing.mjs";
import { isAccountStudentId } from "./profiles.mjs";

export function createAccountRoutes({ demand, plans, payments, accounts, study, limits, profiles, legacyParent, mailContact, mailReset, track, origins, readBody, send, trustedProxy }) {
  async function json(req, size = 8_000) {
    return parseJson(await readBody(req, size));
  }

  function checkLimit(kind, id, req) {
    if (!limits.allow(kind, id, req)) throw new AccountError(429, "Слишком часто. Подождите и повторите.");
  }

  function authenticate(req, role, kind = "access") {
    const session = accounts.verify(req.headers.authorization, limits.clientIp(req), kind);
    if ((role === "student" && !session.student_id) || (role === "parent" && session.student_id)) {
      throw new AccountError(403, role === "student" ? "Выберите профиль ученика." : "Войдите как родитель.");
    }
    return session;
  }

  function authorizeLesson(req, reserve = true) {
    const session = authenticate(req, "student");
    accounts.requireContact(session.user_id);
    const billing = reserve ? accounts.admit(session) : accounts.entitlement(session.user_id).billing;
    if (billing.locked) throw new AccountError(403, billing.message);
    session.billing = billing;
    if (reserve) req.lessonId = billing.lessonId;
    return session;
  }

  // The non-simple marker header forces a preflight for cross-origin cookie requests.
  function cookieMode(req) {
    const marker = req.headers["x-remember-session"];
    if (!marker) return "";
    const origin = req.headers.origin;
    const sameOrigin = firstParty(req);
    if (!sameOrigin && !origins.has(origin)) {
      throw new AccountError(403, "Адрес приложения не разрешён для запоминания входа.");
    }
    if (marker !== "new" && !/^[a-f0-9-]{36}$/.test(marker)) throw new AccountError(400, "Неверный сеанс.");
    return marker;
  }

  const cookieName = "__Host-airf-refresh";
  function firstParty(req) {
    // Fetch Metadata includes scheme and port, even behind the HTTPS proxy.
    if (req.headers["sec-fetch-site"]) return req.headers["sec-fetch-site"] === "same-origin";
    try {
      let protocol = req.socket.encrypted ? "https:" : "http:";
      const forwarded = req.headers["x-forwarded-proto"];
      if (trustedProxy?.(req.socket.remoteAddress ?? "") && typeof forwarded === "string") {
        const value = forwarded.split(",")[0].trim().toLowerCase();
        if (value === "https" || value === "http") protocol = `${value}:`;
      }
      return new URL(req.headers.origin).origin === protocol + "//" + req.headers.host;
    } catch { return false; }
  }

  function cookie(res, token, seconds) {
    const local = firstParty(res.req);
    const flags = "Path=/; HttpOnly; Secure";
    const value = `${cookieName}=${token}; ${flags}; ${local ? "SameSite=Lax" : "SameSite=None; Partitioned"}; Max-Age=${seconds}`;
    // Test 2 issued a partitioned cookie even on the same origin. Expire that
    // copy before installing its rotated successor, including on older browsers.
    const migrate = local && res.req.headers.cookie?.includes(cookieName + "=");
    res.setHeader("Set-Cookie", migrate ? [`${cookieName}=; ${flags}; SameSite=None; Partitioned; Max-Age=0`, value] : value);
  }

  function deliver(res, status, pair, remember) {
    if (!remember) return send(res, status, pair);
    cookie(res, pair.refreshToken, Math.ceil((pair.refreshUntil - pair.issuedAt) / 1000));
    const { refreshToken, ...publicPair } = pair;
    send(res, status, publicPair);
  }

  function refreshHeader(req, marker) {
    if (!marker) return req.headers.authorization;
    const value = (req.headers.cookie || "").split(/;\s*/).find(item => item.startsWith(cookieName + "=" + marker + "."))?.slice(cookieName.length + 1);
    if (!value?.startsWith(marker + ".")) throw new AccountError(401, "Запомненный сеанс закончился.");
    return "Bearer " + value;
  }

  async function route(req, res, url) {
    const path = url.pathname.replace(/\/$/, "");
    const method = req.method;
    const ip = limits.clientIp(req);
    const marker = cookieMode(req);
    if (method === "POST" && ["/api/account/register", "/api/account/login"].includes(path)) {
      // Parent sessions never use cookies even when a legacy client asks to remember one.
      if (marker) throw new AccountError(403, "Запомнить можно только вход ученика. Обновите парту.");
      // Limit before reading the body and before scheduling a password hash.
      checkLimit("LOGIN_ENTRY", ip, req);
      const body = await json(req);
      const login = cleanLogin(body.login);
      checkLimit("AUTH", login || ip, req);
      const mode = path.endsWith("/register") ? "register" : "login";
      if (mode === "register" && !login.includes("@")) throw new AccountError(400,"Укажите email.");
      if (mode === "register" && !mailContact) throw new AccountError(503,"Доставка кодов не настроена.");
      body.remember = false;
      send(res, mode === "register" ? 201 : 200, await accounts.signIn(mode, body, login, ip));
      return;
    }
    if (method === "POST" && ["/api/account/reset/request", "/api/account/reset/confirm"].includes(path)) {
      checkLimit("LOGIN_ENTRY", ip, req);
      const body = await json(req);
      const login = cleanLogin(body.login);
      if (!login) throw new AccountError(400, "Введите email или телефон аккаунта.");
      checkLimit("RESET", login, req);
      if (path.endsWith("/request")) {
        if (!login.includes("@")) throw new AccountError(503, "Для входа по телефону попросите код у владельца парты.");
        if (!mailReset) throw new AccountError(503, "Отправка почты не настроена. Попросите код у владельца парты.");
        if (accounts.resetBlocked(login)) {
          send(res, 200, { ok: true });
          return;
        }
        const challenge = accounts.issueReset(login, true);
        if (challenge) track(Promise.resolve().then(() => mailReset(login, challenge.code))
          .then(() => challenge.activate(), () => challenge.cancel()));
      } else await accounts.resetPassword(login, body.code, body.password);
      send(res, 200, { ok: true });
      return;
    }
    checkLimit("SESSION", ip, req);
    if (method === "POST" && path === "/api/account/refresh") {
      deliver(res, 200, accounts.refresh(refreshHeader(req, marker), ip, Boolean(marker)), marker);
      return;
    }
    if (method === "POST" && path === "/api/account/logout") {
      try {
        const session = accounts.verify(refreshHeader(req, marker), ip, "refresh");
        accounts.logout(session.id);
        if (marker) cookie(res, "", 0);
        send(res, 200, { ok: true });
      } catch (error) {
        throw error;
      }
      return;
    }
    if (method === "POST" && path === "/api/student/activity") {
      const session = authenticate(req, "student");
      checkLimit("ACTIVITY", session.student_id, req);
      const body = await json(req);
      if (!/^[a-zA-Z0-9-]{16,40}$/.test(body.activityId ?? "")) throw new AccountError(400, "Нужен идентификатор занятия.");
      const current = body.stop === true ? authenticate(req, "student") : authorizeLesson(req);
      if (!study.activity(current, body)) throw new AccountError(400, "Нужен идентификатор занятия.");
      send(res, 200, { ok: true, billing: current.billing });
      return;
    }
    if (method==="POST" && demand.enabled && path==="/api/student/paywall") {
      const current = authenticate(req,"student");
      accounts.requireContact(current.user_id);
      checkLimit("DEMAND",current.user_id,req);
      return send(res,200,demand.event((await json(req)).event));
    }
    if (method === "GET" && path === "/api/student/cabinet") {
      const session = authenticate(req, "student");
      const student = accounts.student(session.user_id, session.student_id);
      send(res, 200, { plans, demand:demand.enabled, student: accounts.studentView(student), access: accounts.entitlement(session.user_id),
        stats: study.stats(student.id,Number(url.searchParams.get("page"))) });
      return;
    }
    const session = authenticate(req, "parent");
    const user = session.user_id;
    if (method === "POST" && (["/api/account/checkout","/api/account/student/delete","/api/account/import"].includes(path)
      || (accounts.verified(user) && path.startsWith("/api/account/contact/")))) accounts.requireFresh(session);
    if (method === "GET" && path === "/api/account/cabinet") {
      const verified = accounts.verified(user);
      send(res, 200, { plans, verified, demand:verified && demand.enabled, email:verified && demand.enabled ? accounts.contactTarget(user) : undefined, contactRequired:true, payments: verified && payments.available, testPayments: payments.test, orders: verified ? payments.recent(user) : [], students: verified ? accounts.students(user) : [], access: accounts.entitlement(user) });
      return;
    }
    if (method === "POST" && path === "/api/account/contact/request") {
      checkLimit("RESET", user, req);
      const body = await json(req);
      const login = accounts.contactTarget(user,body.login);
      if (!mailContact || (!login.includes("@") && !mailContact.phone)) throw new AccountError(503,"Попросите владельца подтвердить контакт или укажите доступный email.");
      checkLimit("CONTACT",login,req);
      const code = accounts.contactCode(user, login);
      try { await mailContact(login, code); }
      catch { throw new AccountError(503, "Доставка не удалась. Проверьте адрес."); }
      return send(res,200,{ ok:true });
    }
    if (method === "POST" && path === "/api/account/contact/confirm") {
      checkLimit("RESET",user,req);
      const body = await json(req);
      checkLimit("CONTACT",accounts.challengeLogin(user),req);
      accounts.confirmContact(user,body.code,session.id);
      return send(res,200,{ok:true});
    }
    accounts.requireContact(user);
    if (method==="POST" && ["/api/account/subscription-request","/api/account/demand-event"].includes(path)) {
      const submission = path.endsWith("subscription-request");
      if (!demand.enabled) throw new AccountError(403,"Заявки отключены.");
      checkLimit(submission ? "CHECKOUT" : "DEMAND",user,req);
      const body = await json(req);
      authenticate(req,"parent");
      return send(res,200,submission ? demand.submit(user,accounts.contactTarget(user),body) : demand.event(body.event));
    }
    if (method === "POST" && ["/api/account/checkout","/api/account/payment/status"].includes(path)) {
      checkLimit("CHECKOUT",user,req);
      const body = await json(req);
      const fresh = authenticate(req,"parent");
      if (path.endsWith("checkout")) {
        accounts.requireFresh(fresh);
        return send(res,200,await (body.order !== undefined ? payments.resume(user,body.order) : payments.checkout(user,body)));
      }
      return send(res,200,await payments.status(user,body.order));
    }
    if (method === "POST" && path === "/api/account/promo") {
      checkLimit("PROMO", user, req);
      const body = await json(req);
      authenticate(req, "parent");
      const { status = 200, ...result } = accounts.redeem(user, body.code);
      send(res, status, result);
      return;
    }
    if (method === "POST" && path === "/api/account/students") {
      const body = await json(req);
      authenticate(req, "parent");
      const student = accounts.createStudent(user, { name: body.name, profileId: body.profileId, grade: body.grade });
      send(res, 201, { student });
      return;
    }
    if (method === "POST" && path === "/api/account/import") {
      const body = await json(req, 1_000_000);
      authenticate(req, "parent");
      const hwid = cleanHwid(req.headers["x-hwid"]);
      if (!hwid || !legacyParent.allows(hwid, body.legacyAuthorization)) {
        throw new AccountError(403, "Для переноса войдите по ПИН в старые профили.");
      }
      const local = Array.isArray(body.students) ? body.students : [];
      const deleted = new Set([...profiles.deleted(hwid), ...(Array.isArray(body.deletedIds) ? body.deletedIds : [])]);
      const candidates = new Map();
      for (const item of [...profiles.list(hwid), ...local]) {
        if (typeof item?.id !== "string" || !item.id || item.id.length > 64 || deleted.has(item.id) || isAccountStudentId(item.id)) continue;
        const existing = candidates.get(item.id);
        if (!existing || (item.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) candidates.set(item.id, item);
      }
      const items = [...candidates.values()];
      if (body.preview === true) {
        const { pending, available, alreadyImported } = accounts.planImport(user, items);
        send(res, 200, { candidates: pending.map(({ id, name, grade }) => ({ id, name, grade })), available, alreadyImported });
      } else {
        if (body.ids === undefined) throw new AccountError(409,"Подтвердите выбранные профили.");
        if (body.ids !== undefined && (!Array.isArray(body.ids) || body.ids.some((id) => typeof id !== "string" || !id))) {
          throw new AccountError(400, "Выберите профили для переноса.");
        }
        const selection = body.ids === undefined ? undefined : new Set(body.ids);
        send(res, 200, accounts.importStudents(user, items, selection, study.importPlace));
      }
      return;
    }
    if (method === "GET" && path === "/api/account/student") {
      const student = accounts.student(user, url.searchParams.get("id"));
      send(res, 200, { plans, student: accounts.studentView(student), stats: study.stats(student.id,Number(url.searchParams.get("page"))) });
      return;
    }
    if (method === "POST" && ["/api/account/student/session", "/api/account/student/delete"].includes(path)) {
      const body = await json(req);
      authenticate(req, "parent");
      const student = accounts.student(user, body.id);
      if (path.endsWith("/delete")) {
        accounts.deleteStudent(user, student.id);
        send(res, 200, { ok: true });
      } else if (marker) {
        if (marker !== "new" && marker !== session.id) throw new AccountError(401, "Сеанс изменился.");
        deliver(res, 201, accounts.switchToStudent(session, student.id), true);
      } else send(res, 201, accounts.issue(user, student.id));
      return;
    }
    throw new AccountError(404, "Нет такого адреса.");
  }

  return { route, authorizeLesson, recheckStudent: req => accounts.requireContact(authenticate(req,"student").user_id) };
}

import assert from "node:assert/strict";
import { accountRequest, accountRole, clearAccount, enterAccount, startStudent, studentAuthorization } from "../src/app/account-client.ts";
import { changeParentPin, checkParentPin, enterBrowserKiosk } from "../src/app/shell.ts";

import { pushStudent, readStudents, removeStudent, legacyImportState, syncStudents, openParentSession, clearParentSession, type StudentProfile } from "../src/app/students.ts";

const records = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  },
});
let clock = 1_800_000_000_000;
const realNow = Date.now;
Date.now = () => clock;
try {
  const pinKey = "airf-parent-pin";
  let fullscreenCalls = 0;
  const requestFullscreen = async () => { fullscreenCalls++; };
  await assert.rejects(enterBrowserKiosk({ requestFullscreen }), /Сначала задайте/);
  assert.equal(fullscreenCalls, 0);
  const legacyDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("old-salt:6834"));
  records.set(pinKey, `old-salt:${Buffer.from(legacyDigest).toString("hex")}`);
  assert.equal(await checkParentPin("6834"), true);
  assert.equal(JSON.parse(records.get(pinKey)!).rounds, 300_000);
  for (let count = 0; count < 4; count++) assert.equal(await checkParentPin("0000"), false);
  await assert.rejects(checkParentPin("0000"), /через 30 с/);
  await assert.rejects(changeParentPin("8314", "6834"), /через 30 с/);
  clock += 30_000;
  await changeParentPin("8314", "6834");
  assert.equal(await checkParentPin("6834"), false);
  assert.equal(await checkParentPin("8314"), true);
  assert.equal(JSON.parse(records.get(pinKey)!).failed, 0);
  await assert.rejects(enterBrowserKiosk({ requestFullscreen: async () => { throw new Error("fullscreen denied"); } }), /fullscreen denied/);
  await enterBrowserKiosk({ requestFullscreen });
  assert.equal(fullscreenCalls, 1);

  const base = "https://example.test";
  const issuedAt = 1_000_000;
  const token = (id: string) => ({ accessToken: `a-${id}`, refreshToken: `r-${id}`, issuedAt, expiresAt: issuedAt + 10_000 });
  const sequences: string[] = [];
  globalThis.fetch = async (url, request) => {
    assert.match(String(url), /^https:\/\/example\.test\//);
    const endpoint = new URL(String(url)).pathname;
    const authorization = new Headers(request?.headers).get("Authorization");
    sequences.push(`${endpoint} ${authorization ?? ""}`);
    if (endpoint === "/api/account/login") return Response.json(token("parent"));
    if (endpoint === "/api/account/student/session") {
      assert.equal(authorization, "Bearer a-parent");
      return Response.json(token("student"));
    }
    if (endpoint === "/api/account/refresh") {
      assert.equal(authorization, "Bearer r-student");
      return Response.json(token("rotated"));
    }
    return Response.json({ ok: true });
  };
  await enterAccount(base, "login", "parent@example.test", "test-pass", false);
  assert.equal(accountRole(base), "parent");
  assert.equal(await studentAuthorization(base), undefined);
  await clearAccount();
  assert.ok(sequences.includes("/api/account/logout Bearer r-parent"));
  await assert.rejects(accountRequest(base, "parent", "account/cabinet"), /Войдите как родитель/);
  await enterAccount(base, "login", "parent@example.test", "test-pass", false);
  await startStudent(base, "student-id");
  assert.equal(accountRole(base), "student");
  assert.equal(await studentAuthorization("https://another.test"), undefined);
  assert.ok(sequences.includes("/api/account/logout Bearer r-parent"));
  await assert.rejects(accountRequest(base, "parent", "account/cabinet"), /Войдите как родитель/);
  clock += 8_000;
  assert.deepEqual(await Promise.all([studentAuthorization(base), studentAuthorization(base)]), ["Bearer a-rotated", "Bearer a-rotated"]);
  assert.equal(sequences.filter((entry) => entry.startsWith("/api/account/refresh")).length, 1);
  await clearAccount();
  assert.ok(sequences.includes("/api/account/logout Bearer r-rotated"));
  assert.deepEqual(Array.from(records.keys()), [pinKey]);

  const hwid = "shared-desk";
  const key = `airf-students-v2:${base}:${hwid}`;
  const local: StudentProfile = { id: "0123456789abcdef", name: "Местный ученик", profileId: "primary",
    grade: "3", modules: [], place: null, history: [], reports: [], updatedAt: 1 };
  const foreign = { ...local, id: crypto.randomUUID(), name: "Первая семья", history: [
    { topicId: "count", title: "Счёт", status: "current" as const, note: "Последняя реплика", at: 1 },
  ] };
  pushStudent(base, hwid, foreign);
  assert.equal(records.has(key), false);
  records.set(key, JSON.stringify({ profiles: [local, foreign], edits: { [foreign.id]: foreign, [local.id]: local } }));
  records.set("airf-students-v1", JSON.stringify([local, foreign]));
  assert.deepEqual(readStudents(base, hwid, true), [local]);
  globalThis.fetch = async (url, request) => {
    const endpoint = new URL(String(url)).pathname;
    if (endpoint === "/api/parent/session") return Response.json({ token: "legacy-token", expiresAt: clock + 1000 });
    if (request?.method === "POST") {
      assert.equal(JSON.parse(String(request.body)).profile.id, local.id);
      return Response.json({ profile: local });
    }
    return Response.json({ profiles: [local, foreign] });
  };
  await openParentSession(base, hwid, "8314", "", new AbortController().signal);
  assert.deepEqual(await syncStudents(base, hwid), [local]);
  clearParentSession();
  assert.deepEqual(JSON.parse(records.get(key)!), { profiles: [local], edits: {} });
  assert.equal(records.has("airf-students-v1"), false);
  removeStudent(base, hwid, local.id);
  assert.deepEqual(legacyImportState(base, hwid), { students: [], deletedIds: [local.id] });
} finally {
  Date.now = realNow;
}
console.log("account session and browser PIN checks ok");

// Reload through the public client API. The marker may identify a session but
// must not grant access by itself, and pagehide must not revoke a remembered login.
{
  const { accountForm, parentCabinet } = await import("../src/app/cabinet.ts");
  const family = { verified:false, students:[], access:{ allowed:true, enabled:false, paid:false, promoActive:false, promoUntil:null } };
  const withoutMail = parentCabinet({ ...family, contactRequired:false }, "5", "", null);
  assert.match(withoutMail, /Отправка почты не настроена/);
  assert.match(withoutMail, /account-create-student/);
  assert.doesNotMatch(withoutMail, /account-contact/);
  assert.doesNotMatch(parentCabinet({ ...family, contactRequired:true }, "5", "", null), /account-create-student/);
  const { restoreAccount, closeAccountPage, passwordReset } = await import("../src/app/account-client.ts");
  assert.match(accountForm(false, "", "", true), /disabled aria-busy="true">Входим…/);
  assert.match(accountForm(true, "", "", true), /disabled aria-busy="true">Регистрируем…/);
  const markup = accountForm(false);
  for (const attr of ['method="post"', 'type="submit"', 'autocomplete="username"', 'autocomplete="current-password"', 'name="remember" type="checkbox"']) {
    assert.ok(markup.includes(attr));
  }
  assert.doesNotMatch(markup,/name="remember"[^>]+checked/);
  assert.ok(accountForm(false, "confirm").includes('autocomplete="one-time-code"'));
  assert.ok(accountForm(false, "confirm").includes('autocomplete="new-password"'));
  const base = "https://remember.example.test";
  const marker = crypto.randomUUID();
  const paths: string[] = [];
  let online = true;
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    const headers = new Headers(init?.headers);
    if (path.includes("/reset/")) {
      assert.equal(init?.credentials, "omit");
      return Response.json({ ok: true });
    }
    if (path.endsWith("login") || path.endsWith("/cabinet") || (path.endsWith("/logout") && init?.credentials === "omit")) {
      assert.equal(init?.credentials,"omit");
      return Response.json({ accessToken:"parent",refreshToken:"short",issuedAt:0,expiresAt:600000 });
    }
    assert.equal(init?.credentials, "include");
    assert.equal(headers.get("X-Remember-Session"), path.endsWith("/student/session") ? "new" : marker);
    if (!online) throw new Error("offline");
    return Response.json({ accessToken: marker + ".short-lived", role: "student", issuedAt: 0, expiresAt: 600_000 });
  };
  await enterAccount(base, "login", "family@example.test", "test-only-password", true);
  assert.equal(records.get("airf-remember:" + base), undefined);
  await startStudent(base,"child");
  assert.equal(records.get("airf-remember:" + base), marker);
  closeAccountPage();
  assert.equal(paths.at(-1),"/api/student/cabinet");
  online = false;
  await assert.rejects(restoreAccount(base), /недоступен/);
  assert.equal(records.get("airf-remember:" + base), marker);
  online = true;
  assert.equal(await restoreAccount(base), "student");
  assert.equal(await restoreAccount("https://unrelated.example.test"), undefined);
  await clearAccount();
  assert.equal(await restoreAccount(base), undefined);
  assert.equal(paths.at(-1), "/api/account/logout");
  await passwordReset(base, "family@example.test");
  await passwordReset(base, "family@example.test", { code: "12345678", password: "replacement-password" });
  assert.deepEqual(paths.slice(-2), ["/api/account/reset/request", "/api/account/reset/confirm"]);
}

// F5 rotates tab credentials. A new navigation never restores the parent.
{
  const entries = new Map<string,string>();
  Object.defineProperty(globalThis, "sessionStorage", { value: {
    getItem: (key:string) => entries.get(key) ?? null,
    setItem: (key:string, value:string) => entries.set(key, value),
    removeItem: (key:string) => entries.delete(key),
  } });
  let navigation = "reload";
  Object.defineProperty(performance, "getEntriesByType", { configurable:true, value: () => [{ type:navigation }] });
  const base = "https://tab.example.test";
  let page = 0, expired = false, remembered = false;
  const reload = () => import("../src/app/account-client.ts?reload=" + ++page);
  let refresh = "";
  globalThis.fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    const path = String(url);
    if (path.endsWith("refresh")) {
      assert.equal(headers.get("Authorization"), "Bearer " + refresh);
      if (expired) return Response.json({}, { status:401 });
    }
    if (path.endsWith("student/session")) remembered = headers.get("X-Remember-Session") === "new";
    if (path.endsWith("cabinet") || path.endsWith("logout")) return Response.json({});
    const role = path.endsWith("student/session") || (path.endsWith("refresh") && refresh.startsWith("student")) ? "student" : "parent";
    refresh = role + crypto.randomUUID();
    return Response.json({ role, accessToken:crypto.randomUUID()+".access", refreshToken:remembered ? undefined : refresh, issuedAt:0, expiresAt:600000 });
  };
  let client = await reload();
  await client.enterAccount(base,"register","test@example.test","test-password",true);
  assert.ok(!JSON.stringify([...records]).includes(refresh));
  client = await reload();
  assert.equal(await client.restoreAccount(base),"parent");
  await client.startStudent(base,"child");
  assert.ok(remembered && entries.size === 0);
  await client.clearAccount();
  remembered = false;
  await client.enterAccount(base,"login","test@example.test","test-password");
  await client.startStudent(base,"child");
  client = await reload();
  assert.equal(await client.restoreAccount(base),"student");
  await client.clearAccount();
  assert.equal(await (await reload()).restoreAccount(base),undefined);
  await client.enterAccount(base,"login","test@example.test","test-password");
  expired = true;
  await assert.rejects((await reload()).restoreAccount(base), /Сеанс завершён/);
  assert.equal(entries.size,0);
  await client.enterAccount(base,"login","test@example.test","test-password");
  navigation = "navigate";
  assert.equal(await (await reload()).restoreAccount(base),undefined);
  Reflect.deleteProperty(performance, "getEntriesByType");
}

// WebView2 uses the same HttpOnly session cookie as browsers.
{
  Reflect.deleteProperty(globalThis, "window");
  const base = "https://browser-reload.example.test";
  let marker = crypto.randomUUID();
  let cookie = false;
  let page = 0;
  const reload = () => import("../src/app/account-client.ts?web=" + ++page) as Promise<typeof import("../src/app/account-client.ts")>;
  globalThis.fetch = async (url, init) => {
    const path = String(url);
    const remembered = new Headers(init?.headers).get("X-Remember-Session");
    assert.equal(init?.credentials, remembered ? "include" : "omit");
    if (path.endsWith("/login")) {
      assert.equal(remembered,null);
      return Response.json({accessToken:"parent",issuedAt:0,expiresAt:600000});
    }
    if (path.endsWith("/student/session")) cookie = remembered === "new";
    if (path.endsWith("/refresh")) {
      assert.ok(cookie && remembered === marker);
      marker = crypto.randomUUID();
    }
    if (path.endsWith("/logout") && remembered) { assert.equal(remembered, marker); cookie = false; }
    return Response.json({ role: "student", accessToken: marker + ".short", issuedAt: 0, expiresAt: 1 });
  };
  let client = await reload();
  await client.enterAccount(base, "login", "test@example.test", "test-password", true);
  await client.startStudent(base,"child");
  client.closeAccountPage();
  client = await reload();
  assert.equal(await client.restoreAccount(base), "student");
  await client.accountRequest(base, "student", "student/cabinet");
  await client.accountRequest(base, "student", "student/cabinet");
  assert.equal(records.get("airf-remember:" + base), marker);
  await client.clearAccount();
  assert.equal(cookie, false);
  assert.equal(await (await reload()).restoreAccount(base), undefined);
  await client.enterAccount(base, "login", "test@example.test", "test-password", false);
  assert.equal(await (await reload()).restoreAccount(base), undefined);
  records.set("airf-remember:" + base, marker);
  globalThis.fetch = async () => Response.json({}, { status:401 });
  await assert.rejects((await reload()).restoreAccount(base), /Сеанс завершён/);
  assert.ok(!records.has("airf-remember:" + base));
}

// Two isolated windows with shared storage and without Web Locks. A late
// refresh must not resurrect the previous child or remove a newer marker.
{
  Object.defineProperty(navigator,"locks",{value:undefined,configurable:true});
  const base = "https://two-tabs.example.test";
  const first = await import("../src/app/account-client.ts?tab=first");
  const second = await import("../src/app/account-client.ts?tab=second");
  const key = "airf-remember:"+base;
  const marker = crypto.randomUUID();
  records.set(key,marker);
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  const reply = (id:string) => Response.json({ role:"student", accessToken:id+"."+crypto.randomUUID(),issuedAt:0,expiresAt:600000 });
  globalThis.fetch = async()=>{started.resolve();return response.promise;};
  const pending = first.restoreAccount(base);
  await started.promise;
  const next = crypto.randomUUID();
  records.set(key,next);
  globalThis.fetch = async()=>reply(next);
  assert.equal(await second.restoreAccount(base),"student");
  response.resolve(reply(marker));
  assert.equal(await pending,undefined);
  assert.equal(records.get(key),next);
  let refreshes=0, reads=0;
  globalThis.fetch = async url=>{
    if (String(url).endsWith("refresh")) { refreshes++; return reply(next); }
    reads++;
    return Response.json({error:"stale"},{status:401});
  };
  await assert.rejects(second.accountRequest(base,"student","student/cabinet"));
  assert.equal(refreshes,1);
  assert.equal(reads,2);
  assert.equal(records.get(key),next);
  globalThis.fetch = async()=>{throw new Error("offline");};
  await assert.rejects(second.clearAccount(base),/не подтверждён/);
  assert.equal(second.accountRole(base),undefined);
  assert.ok(!records.has(key) && records.has("airf-revoke:"+base));
  globalThis.fetch = async url=>{
    assert.ok(String(url).endsWith("/logout"));
    return Response.json({ok:true});
  };
  assert.equal(await first.restoreAccount(base),undefined);
  assert.ok(!records.has("airf-revoke:"+base));
  Reflect.deleteProperty(navigator,"locks");
  console.log("M-21 concurrent windows and offline logout ok");
}

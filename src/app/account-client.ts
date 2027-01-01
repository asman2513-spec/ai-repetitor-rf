import { local as localStorage, tab } from "./storage.ts";
import type { LevelId } from "../content/catalog.ts";

export interface AccountStudent {
  id: string;
  name: string;
  profileId: string;
  grade: string;
}

export interface AccountAccess {
  enabled: boolean;
  allowed: boolean;
  owner?: boolean;
  billing?: { remainingMs: number; message?: string; plan?:string; remainingLessons?:number;
    lessonMs?:number; slotMs?:number; reason?:string; resetAt?:number; serverTime?:number };
  paid: boolean;
  discountPercent?: number;
  promoActive: boolean;
  promoUntil: number | null;
}

interface Totals {
  activeMs: number;
  correct: number;
  incorrect: number;
  homeworkCorrect: number;
  homeworkIncorrect: number;
  homeworkChecks: number;
}

export interface StudentStats {
  page?: number;
  more?: boolean;
  totals: Totals;
  days: (Totals & { day: string })[];
  topics: { id: string; moduleId: string; title: string }[];
  modules: { id: string; title: string; verified?: number; completed: number; total: number }[];
  place: { moduleId: string; topicId: string; title: string; level: LevelId; step: number; phase: string; note: string } | null;
  homework: { at: number; task: string; verdict: "correct" | "incorrect" | "ungraded"; done: number }[];
}

export interface ParentCabinet {
  verified?: boolean;
  contactRequired?: boolean;
  demand?: boolean;
  email?: string;
  payments?: boolean;
  testPayments?: boolean;
  orders?: {id:string; plan:string; amount:number; state:string}[];
  confirmation?: string;
  plans?: { id: string; title: string; rubles: number; periodMonths: number; lessons?:number; minutes?:number }[];
  students: AccountStudent[];
  access: AccountAccess;
}

export interface StudentCabinet {
  demand?: boolean;
  access?: AccountAccess;
  plans?: ParentCabinet["plans"];
  student: AccountStudent;
  stats: StudentStats;
}

interface TokenPair {
  accessToken: string;
  refreshToken?: string;
  role?: Role;
  expiresAt: number;
  issuedAt: number;
}

type Role = "parent" | "student";
interface Session {
  base: string;
  role: Role;
  tokens: TokenPair;
  expiry: number;
  marker?: string;
  rememberStudent?: boolean;
  renewing?: Promise<void>;
}

export class AccountRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let session: Session | undefined;

async function request<T>(base: string, path: string, token?: string, body?: object, keepalive = false, extraHeaders?: HeadersInit): Promise<T> {
  const headers = new Headers(extraHeaders);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (body) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base.replace(/\/$/, "")}/api/${path}`, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers,
    credentials: headers.has("X-Remember-Session") ? "include" : "omit",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    keepalive,
  }).catch(() => {
    throw new AccountRequestError(0, "Сервер кабинета недоступен.");
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new AccountRequestError(response.status, data?.error || "Сервер кабинета не ответил.");
  }
  return data as T;
}

// Only a reload of this tab may resume a non-persistent session.
// Always rotate through the server so its idle and absolute limits still apply.
const tabKey = (base: string) => "airf-session:" + base;
const expired = () => new AccountRequestError(401, "Сеанс завершён. Войдите заново.");

function updateTokens(current: Session, tokens: TokenPair): void {
  if (session === current) {
    const key = tabKey(current.base);
    if (!current.marker && tokens.refreshToken) {
      tab.setItem(key, JSON.stringify({ token: tokens.refreshToken, remember: current.rememberStudent }));
    } else tab.removeItem(key);
  }
  current.tokens = tokens;
  current.expiry = Date.now() + tokens.expiresAt - tokens.issuedAt;
}

// Only a public, origin-scoped marker is visible to localStorage.
const storageKey = (base: string) => "airf-remember:" + base;
const cookieHeaders = (id?: string) => id ? { "X-Remember-Session": id } : undefined;
const revokeKey = (base: string) => "airf-revoke:" + base;
let queue = Promise.resolve();
async function exclusive<T>(base: string, work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request(storageKey(base), work);
  const next = queue.then(work);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("storage", event => {
  if (session?.marker && event.key === storageKey(session.base) && session.marker !== localStorage.getItem(event.key)) {
    session = undefined;
    window.dispatchEvent(new Event("account-closed"));
  }
});

async function useSession(base: string, role: Role, tokens: TokenPair, remember = false): Promise<void> {
  const previous = session;
  const marker = role === "student" && remember ? tokens.accessToken.split(".")[0] : undefined;
  session = { base, role, tokens, expiry: 0, marker, rememberStudent: remember };
  updateTokens(session, tokens);
  if (marker) {
    try { localStorage.required(storageKey(base), marker); }
    catch (error) {
      session = undefined;
      await revokeCookie(base,marker);
      throw error;
    }
  }
  else localStorage.removeItem(storageKey(base));
  if (previous && !previous.marker && !marker) await revoke(previous);
}

function forget(current: Session): void {
  if (current.marker && localStorage.getItem(storageKey(current.base)) === current.marker) {
    localStorage.removeItem(storageKey(current.base));
  }
  if (session === current) {
    tab.removeItem(tabKey(current.base));
    session = undefined;
    if (typeof window !== "undefined" && window.dispatchEvent) window.dispatchEvent(new Event("account-closed"));
  }
}

export async function clearAccount(base?: string): Promise<void> {
  const previous = session;
  const target = previous?.base ?? base;
  if (target === undefined) return;
  tab.removeItem(tabKey(target));
  const marker = previous?.marker ?? localStorage.getItem(storageKey(target)) ?? localStorage.getItem(revokeKey(target));
  session = undefined;
  return exclusive(target, async () => {
    const active = localStorage.getItem(storageKey(target));
    if (marker && active && active !== marker) return;
    if (marker) {
      localStorage.removeItem(storageKey(target));
      localStorage.setItem(revokeKey(target), marker);
    }
    const ok = previous ? await revoke(previous) : !marker || await revokeCookie(target, marker);
    if (!ok) throw new Error("Сеанс закрыт локально. Отзыв на сервере не подтверждён. Повторите выход при подключении.");
    if (marker && localStorage.getItem(revokeKey(target)) === marker) localStorage.removeItem(revokeKey(target));
  });
}

export function closeAccountPage(): void {
  if (session && !session.marker) void clearAccount().catch(() => undefined);
}

async function revokeCookie(base: string, marker: string) {
  try {
    await request(base, "account/logout", undefined, {}, true, cookieHeaders(marker));
    return true;
  } catch (e) { return e instanceof AccountRequestError && e.status === 401; }
}

async function revoke(current: Session) {
  if (current.marker) return revokeCookie(current.base, current.marker);
  try {
    await request(current.base, "account/logout", current.tokens.refreshToken, {}, true);
    return true;
  } catch (e) { return e instanceof AccountRequestError && e.status === 401; }
}

async function renew(base: string, marker?: string, token?: string): Promise<TokenPair> {
  return exclusive(base, async () => {
    if (marker && localStorage.getItem(storageKey(base)) !== marker)
      throw new AccountRequestError(401, "Сеанс изменился.");
    const tokens = await request<TokenPair>(base, "account/refresh", token, {}, false, cookieHeaders(marker));
    if (marker) {
      // A different tab may have signed out or switched users while the request was in flight.
      if (localStorage.getItem(storageKey(base)) !== marker)
        throw new AccountRequestError(401, "Сеанс изменился.");
      localStorage.required(storageKey(base), tokens.accessToken.split(".")[0]!);
    }
    return tokens;
  });
}

export async function restoreAccount(base: string): Promise<Role | undefined> {
  let marker = localStorage.getItem(storageKey(base));
  if (localStorage.getItem(revokeKey(base))) {
    await clearAccount(base);
    return;
  }
  const key = tabKey(base);
  const saved = tab.getItem(key);
  if (saved) {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (navigation?.type !== "reload") tab.removeItem(key);
    else {
      let state;
      try { state = JSON.parse(saved); } catch { /* Discard malformed state below. */ }
      if (typeof state?.token !== "string" || !state.token) {
        tab.removeItem(key);
        throw expired();
      }
      try {
        const tokens = await renew(base, undefined, state.token);
        if (tab.getItem(key) !== saved) return;
        if (!tokens.role || !tokens.refreshToken) throw expired();
        session = { base, role: tokens.role, tokens, expiry: 0, rememberStudent: state.remember === true };
        updateTokens(session, tokens);
        return tokens.role;
      } catch (error) {
        if (!(error instanceof AccountRequestError && error.status === 401)) throw error;
        if (tab.getItem(key) !== saved) return;
        tab.removeItem(key);
        throw expired();
      }
    }
  }
  if (!marker) return;
  try {
    const tokens = await renew(base, marker);
    marker = tokens.accessToken.split(".")[0]!;
    if (localStorage.getItem(storageKey(base)) !== marker || !tokens.role) return;
    if (tokens.role !== "student") { await clearAccount(base); return; }
    session = { base, role: tokens.role, tokens, marker, expiry: 0 };
    updateTokens(session, tokens);
    return tokens.role;
  } catch (error) {
    if (!(error instanceof AccountRequestError && error.status === 401)) throw error;
    if (localStorage.getItem(storageKey(base)) === marker) {
      localStorage.removeItem(storageKey(base));
      throw expired();
    }
  }
}

export function accountRole(base: string): Role | undefined {
  return session?.base === base ? session.role : undefined;
}

async function currentToken(base: string, role: Role, force = false): Promise<string> {
  const current = session;
  if (!current || current.base !== base || current.role !== role) {
    throw new AccountRequestError(401, role === "student" ? "Войдите в кабинет и выберите ученика." : "Войдите как родитель.");
  }
  if (!current.renewing && (force || Date.now() >= current.expiry - 5000)) {
    current.renewing = renew(base, current.marker, current.tokens.refreshToken)
      .then((tokens) => {
        if (current.marker) current.marker = tokens.accessToken.split(".")[0];
        updateTokens(current, tokens);
      })
      .catch(async (error: unknown) => {
        if (session === current && error instanceof AccountRequestError && error.status === 401) {
          forget(current);
          throw expired();
        }
        throw error;
      })
      .finally(() => { current.renewing = undefined; });
  }
  await current.renewing;
  if (session !== current) throw new AccountRequestError(401, "Войдите в новый сеанс.");
  return current.tokens.accessToken;
}

export async function studentAuthorization(base: string): Promise<string | undefined> {
  if (accountRole(base) !== "student") return undefined;
  return `Bearer ${await currentToken(base, "student")}`;
}

export async function accountRequest<T>(base: string, role: Role, path: string, body?: object, headers?: HeadersInit): Promise<T> {
  const current = session;
  const token = await currentToken(base, role);
  try {
    return await request(base, path, token, body, false, headers);
  } catch (error) {
    const safe = body === undefined || path === "student/activity" || path === "account/payment/status" ||
      (path === "account/checkout" && ("operation" in body || "order" in body));
    if (!safe || !(error instanceof AccountRequestError) || error.status !== 401 || session !== current) throw error;
    const renewed = await currentToken(base, role, session?.tokens.accessToken === token);
    if (session !== current) throw error;
    return request(base, path, renewed, body, false, headers);
  }
}

export async function enterAccount(base: string, mode: "login" | "register", login: string, password: string, remember = false): Promise<void> {
  await exclusive(base, async () => {
    const old = localStorage.getItem(storageKey(base)) ?? localStorage.getItem(revokeKey(base));
    if (old) {
      if (!await revokeCookie(base, old)) throw new Error("Сначала завершите предыдущий сеанс.");
      localStorage.removeItem(storageKey(base));
      localStorage.removeItem(revokeKey(base));
    }
    const tokens = await request<TokenPair>(base, `account/${mode}`, undefined, { login, password });
    await useSession(base, "parent", tokens, remember);
  });
}

export async function startStudent(base: string, id: string): Promise<StudentCabinet> {
  const parent = session;
  const access = await currentToken(base, "parent");
  await exclusive(base, async () => {
    const marker = parent?.marker;
    if (parent !== session || (marker && marker !== localStorage.getItem(storageKey(base))))
      throw new AccountRequestError(401, "Сеанс изменился.");
    const remember = !!parent?.rememberStudent;
    const tokens = await request<TokenPair>(base, "account/student/session", access, { id }, false, cookieHeaders(remember ? "new" : marker));
    await useSession(base, "student", tokens, remember);
  });
  return accountRequest<StudentCabinet>(base, "student", "student/cabinet");
}

export async function passwordReset(base: string, login: string, replacement?: { code: string; password: string }): Promise<void> {
  await request(base, replacement ? "account/reset/confirm" : "account/reset/request", undefined, { login, ...replacement });
}

export function stopStudy(base: string, activityId: string): void {
  const current = session;
  if (current?.base !== base || current.role !== "student") return;
  void request(base, "student/activity", current.tokens.accessToken, { activityId, stop: true }, true).catch(() => undefined);
}

// A 401 is returned before the server admits an operation. Retry once with
// the same attempt, body, session and abort deadline.
export async function studentFetch(base: string, url: string, init: RequestInit) {
  const snapshot = session;
  const response = await fetch(url, init);
  const headers = new Headers(init.headers);
  const sent = headers.get("Authorization");
  if (response.status !== 401 || !sent || !snapshot || session !== snapshot ||
      snapshot.base !== base || snapshot.role !== "student" || init.signal?.aborted) return response;
  const token = await currentToken(base, "student", sent === "Bearer " + snapshot.tokens.accessToken);
  if (session !== snapshot || init.signal?.aborted) return response;
  headers.set("Authorization", "Bearer " + token);
  return fetch(url, { ...init, headers });
}

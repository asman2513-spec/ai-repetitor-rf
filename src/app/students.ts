import { local as localStorage } from "./storage.ts";
import { apiUrl } from "./server-client.ts";

export interface StudentPlace {
  revision?: string;
  level?: "starter" | "confident" | "advanced";
  moduleId: string;
  topicId: string;
  step: number;
  phase: string;
}

export interface StudentHistory {
  moduleId?: string;
  revision?: string;
  level?: StudentPlace["level"];
  topicId: string;
  title: string;
  status: "current" | "done";
  note: string;
  at: number;
}

export interface StudentReport {
  at: number;
  task: string;
  struggles: string;
  summary: string;
}

export interface StudentProfile {
  revision?: number;
  id: string;
  name: string;
  profileId: string;
  grade: string;
  modules: string[];
  place: StudentPlace | null;
  history: StudentHistory[];
  reports: StudentReport[];
  updatedAt: number;
}

const KEY = "airf-students-v1";

// Local profiles use 16 hex digits. Full UUIDv4 IDs belong to accounts.
const isAccountId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

function validProfile(item: StudentProfile): boolean {
  const text = (value: unknown,max: number) => typeof value === "string" && value.length <= max;
  const place = item?.place;
  return !!item && text(item.id,64) && !!item.id && text(item.name,40) && text(item.profileId,40) &&
    text(item.grade,12) && Array.isArray(item.modules) && item.modules.every(id => text(id,120)) &&
    Array.isArray(item.history) && item.history.length <= 100 && item.history.every(turn =>
      !!turn && text(turn.topicId,120) && text(turn.title,240) && text(turn.note,500) && ["current","done"].includes(turn.status)) &&
    Array.isArray(item.reports) && item.reports.length <= 100 && item.reports.every(entry => !!entry && text(entry.summary,2000)) &&
    (!place || (text(place.moduleId,120) && text(place.topicId,120) && Number.isSafeInteger(place.step) &&
      (place.level === undefined || ["starter","confident","advanced"].includes(place.level))));
}

function cleanCache(cache: StudentCache): boolean {
  const profiles = cache.profiles.filter(item => validProfile(item) && !isAccountId(item.id));
  let changed = profiles.length !== cache.profiles.length;
  cache.profiles = profiles;
  for (const id of Object.keys(cache.edits)) {
    const edit = cache.edits[id];
    if (!isAccountId(id) && (edit === null || (edit && validProfile(edit) && edit.id === id))) continue;
    delete cache.edits[id];
    changed = true;
  }
  return changed;
}

interface StudentCache {
  removed?: Record<string, number>;
  profiles: StudentProfile[];
  edits: Record<string, StudentProfile | null>;
}

interface ParentSession {
  key: string;
  token: string;
  expiresAt: number;
  abort: AbortController;
}

let session: ParentSession | undefined;
const syncing = new Map<string, Promise<StudentProfile[]>>();

function cacheKey(base: string, hwid: string): string {
  return `airf-students-v2:${base || location.origin}:${hwid}`;
}

function readCache(key: string): StudentCache {
  try {
    const cache = JSON.parse(localStorage.getItem(key) ?? "null") as StudentCache | null;
    if (cache && Array.isArray(cache.profiles) && cache.edits) {
      if (cleanCache(cache)) writeCache(key, cache);
      return cache;
    }
  } catch {
    /* повреждённый кэш */
  }
  return { profiles: [], edits: {} };
}

function writeCache(key: string, cache: StudentCache): void {
  localStorage.setItem(key, JSON.stringify(cache));
}

export function readStudents(base: string, hwid: string, migrate = false): StudentProfile[] {
  // Clean inactive scopes too, so switching server or device cannot expose an old copy.
  if (migrate) {
    for (const stored of localStorage.keys()) {
      if (stored.startsWith("airf-students-v2:")) readCache(stored);
    }
  }
  const key = cacheKey(base, hwid);
  const cache = readCache(key);
  if (migrate && localStorage.getItem(KEY) !== null) {
    try {
      const legacy = JSON.parse(localStorage.getItem(KEY)!) as StudentProfile[];
      if (Array.isArray(legacy)) {
        cache.profiles = merge(legacy.filter(item => validProfile(item) && !isAccountId(item.id) && !Object.hasOwn(cache.edits, item.id)), cache.profiles);
        if (!localStorage.setItem(key,JSON.stringify(cache))) return cache.profiles;
        if (legacy.every(item => validProfile(item) || isAccountId(item?.id))) localStorage.removeItem(KEY);
      }
    } catch {
      /* при сбое сохраняем старый кэш */
    }
  }
  return cache.profiles;
}

export function legacyImportState(base: string, hwid: string) {
  const { profiles, edits } = readCache(cacheKey(base, hwid));
  const deletedIds = Object.keys(edits).filter((id) => edits[id] === null);
  const students = profiles.map(({ id, name, profileId, grade, place, history, updatedAt }) => ({
    id, name, profileId, grade, place, updatedAt,
    history: history.filter((entry) => entry.topicId === place?.topicId).slice(0, 1),
  }));
  return { students, deletedIds };
}

function merge(local: StudentProfile[], remote: StudentProfile[]): StudentProfile[] {
  const map = new Map<string, StudentProfile>();
  for (const item of [...local, ...remote]) {
    const prev = map.get(item.id);
    if (!prev || ((item.revision || prev.revision) ? (item.revision ?? 0) > (prev.revision ?? 0) : (item.updatedAt ?? 0) >= (prev.updatedAt ?? 0))) map.set(item.id, item);
  }
  return [...map.values()];
}

export function clearParentSession(): void {
  session?.abort.abort();
  session = undefined;
}

export function legacyAuthorization(base: string, hwid: string): string | undefined {
  return session?.key === cacheKey(base, hwid) && session.expiresAt > Date.now() ? `Bearer ${session.token}` : undefined;
}

export async function openParentSession(base: string, hwid: string, pin: string, enrollmentCode: string, signal: AbortSignal) {
  try {
    const response = await fetch(apiUrl(base, "/api/parent/session"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hwid": hwid },
      body: JSON.stringify({ pin, setup: true, enrollmentCode }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    const body = (await response.json()) as { token?: string; expiresAt?: number; error?: string; enrollmentRequired?: boolean };
    if (response.ok && body.token && body.expiresAt && !signal.aborted) {
      clearParentSession();
      session = { key: cacheKey(base, hwid), token: body.token, expiresAt: body.expiresAt, abort: new AbortController() };
      return { ok: true };
    }
    return { ok: false, enrollmentRequired: body.enrollmentRequired, error: body.error || "Сервер профилей недоступен." };
  } catch {
    return { ok: false, error: "Сервер профилей недоступен." };
  }
}

async function flushStudents(base: string, hwid: string, current: ParentSession): Promise<StudentProfile[]> {
  const key = current.key;
  const headers = {
    "Content-Type": "application/json",
    "X-Hwid": hwid,
    Authorization: `Bearer ${current.token}`,
  };
  const request = (path: string, body?: object) => fetch(apiUrl(base, path), {
    method: body ? "POST" : "GET",
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.any([current.abort.signal, AbortSignal.timeout(8000)]),
  });
  try {
    for (const [id, profile] of Object.entries(readCache(key).edits)) {
      if (session !== current) break;
      const response = await (profile ? request("/api/profiles", { profile }) : request("/api/profiles/delete", { id, revision: readCache(key).removed?.[id] }));
      if (session !== current) break;
      if (response.status === 409) {
        if (!confirm("Профиль изменён или удалён на сервере. Загрузить серверную версию и отменить местную правку?")) return readCache(key).profiles;
        const cache = readCache(key);
        if (JSON.stringify(cache.edits[id]) === JSON.stringify(profile)) {
          delete cache.edits[id];
          cache.profiles = cache.profiles.filter(x => x.id !== id);
          writeCache(key, cache);
        }
        continue;
      }
      if (!response.ok) break;
      const { profile: saved } = await response.json();
      const cache = readCache(key);
      if (saved?.revision) {
        for (const item of [cache.profiles.find(x => x.id === id), cache.edits[id]]) if (item) item.revision = saved.revision;
        if (profile) profile.revision = saved.revision;
        writeCache(key, cache);
      }
      if (JSON.stringify(cache.edits[id]) === JSON.stringify(profile)) {
        delete cache.edits[id];
        if (cache.removed) delete cache.removed[id];
        writeCache(key, cache);
      }
    }
    if (session === current) {
      const response = await request("/api/profiles");
      if (response.ok) {
        const body = (await response.json()) as { profiles?: StudentProfile[]; deletedIds?: string[] };
        if (session === current && Array.isArray(body.profiles)) {
          const cache = readCache(key);
          cache.profiles = cache.profiles.filter(x => Object.hasOwn(cache.edits, x.id) || !body.deletedIds?.includes(x.id));
          cache.profiles = merge(cache.profiles, body.profiles.filter((profile) => validProfile(profile) && !isAccountId(profile.id) && !Object.hasOwn(cache.edits, profile.id)));
          writeCache(key, cache);
        }
      }
    }
  } catch {
    /* pending edits stay in the local cache */
  }
  return readCache(key).profiles;
}

export async function syncStudents(base: string, hwid: string): Promise<StudentProfile[]> {
  const key = cacheKey(base, hwid);
  const current = session;
  if (!current || current.key !== key || current.expiresAt <= Date.now()) return readCache(key).profiles;
  const previous = syncing.get(key);
  const next = previous ? previous.then(() => flushStudents(base, hwid, current)) : flushStudents(base, hwid, current);
  syncing.set(key, next);
  try {
    return await next;
  } finally {
    if (syncing.get(key) === next) syncing.delete(key);
  }
}

export function pushStudent(base: string, hwid: string, profile: StudentProfile): StudentProfile {
  if (isAccountId(profile.id)) return profile;
  const key = cacheKey(base, hwid);
  const cache = readCache(key);
  const previous = cache.profiles.find(x => x.id === profile.id);
  const next = { ...profile, revision: profile.revision ?? previous?.revision, updatedAt: Date.now() };
  cache.profiles = [next, ...cache.profiles.filter((item) => item.id !== next.id)];
  cache.edits = { ...cache.edits, [next.id]: next };
  writeCache(key, cache);
  void syncStudents(base, hwid);
  return next;
}

export function removeStudent(base: string, hwid: string, id: string): void {
  const key = cacheKey(base, hwid);
  const cache = readCache(key);
  const revision = cache.profiles.find(item => item.id === id)?.revision;
  if (revision) cache.removed = { ...cache.removed, [id]: revision };
  cache.profiles = cache.profiles.filter((item) => item.id !== id);
  cache.edits = { ...cache.edits, [id]: null };
  writeCache(key, cache);
  void syncStudents(base, hwid);
}

export function hasEdits(base: string, hwid: string) {
  return Object.keys(readCache(cacheKey(base, hwid)).edits).length > 0;
}

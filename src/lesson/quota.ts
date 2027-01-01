export type PlanId = "free" | "standard" | "intensive";

export interface Prices {
  standard: number;
  intensive: number;
}

/** Пример из переписки, не прайс. */
export const EXAMPLE_PRICES: Prices = { standard: 1490, intensive: 2990 };

export const FREE_MS = 10 * 60 * 1000;
export const LESSON_MS = 40 * 60 * 1000;
export const BREAK_MS = 10 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export interface QuotaRecord {
  v: 1;
  windowStart: number;
  lastWall: number;
  usedMs: number;
  lessonsToday: number;
  plan: PlanId;
  tamper: boolean;
  seal: string;
}

export interface QuotaView {
  record: QuotaRecord;
  freeLeftMs: number;
  locked: boolean;
  tamper: boolean;
}

function payload(record: Omit<QuotaRecord, "seal">): string {
  return JSON.stringify([
    record.v,
    record.windowStart,
    record.lastWall,
    record.usedMs,
    record.lessonsToday,
    record.plan,
    record.tamper,
  ]);
}

export function sealOf(record: Omit<QuotaRecord, "seal">): string {
  let sum = 2166136261;
  const value = payload(record);
  for (let index = 0; index < value.length; index += 1) {
    sum ^= value.charCodeAt(index);
    sum = Math.imul(sum, 16777619);
  }
  return (sum >>> 0).toString(16);
}

export function blankQuota(now: number): QuotaRecord {
  const draft = {
    v: 1 as const,
    windowStart: now,
    lastWall: now,
    usedMs: 0,
    lessonsToday: 0,
    plan: "free" as const,
    tamper: false,
  };
  return { ...draft, seal: sealOf(draft) };
}

export function readQuota(raw: string | null, now: number): QuotaView {
  if (!raw) return view(blankQuota(now));
  try {
    const parsed = JSON.parse(raw) as QuotaRecord;
    const { seal, ...rest } = parsed;
    if (parsed.v !== 1 || seal !== sealOf(rest)) {
      const locked = blankQuota(now);
      locked.usedMs = FREE_MS;
      locked.tamper = true;
      locked.seal = sealOf(locked);
      return view(locked);
    }
    return view(advance(parsed, now));
  } catch {
    const locked = blankQuota(now);
    locked.usedMs = FREE_MS;
    locked.tamper = true;
    locked.seal = sealOf(locked);
    return view(locked);
  }
}

export function advance(record: QuotaRecord, now: number): QuotaRecord {
  const next = { ...record };
  if (now + 120_000 < record.lastWall) {
    next.tamper = true;
    next.usedMs = Math.max(next.usedMs, FREE_MS);
    next.seal = sealOf(next);
    return next;
  }
  if (now - record.windowStart >= DAY_MS) {
    next.windowStart = now;
    next.usedMs = 0;
    next.lessonsToday = 0;
    next.tamper = false;
  }
  next.lastWall = now;
  next.seal = sealOf(next);
  return next;
}

export function spend(record: QuotaRecord, deltaMs: number, now: number): QuotaRecord {
  const next = advance(record, now);
  if (next.plan === "free" && !next.tamper) next.usedMs += Math.max(0, deltaMs);
  if (now > next.lastWall) next.lastWall = now;
  next.seal = sealOf(next);
  return next;
}

export function startLesson(record: QuotaRecord, now: number): { record: QuotaRecord; allowed: boolean } {
  const next = advance(record, now);
  if (next.plan === "free") return { record: next, allowed: next.usedMs < FREE_MS && !next.tamper };
  const cap = next.plan === "standard" ? 3 : 10;
  if (next.lessonsToday >= cap) return { record: next, allowed: false };
  next.lessonsToday += 1;
  next.seal = sealOf(next);
  return { record: next, allowed: true };
}

function view(record: QuotaRecord): QuotaView {
  return {
    record,
    freeLeftMs: Math.max(0, FREE_MS - record.usedMs),
    locked: record.tamper || (record.plan === "free" && record.usedMs >= FREE_MS),
    tamper: record.tamper,
  };
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

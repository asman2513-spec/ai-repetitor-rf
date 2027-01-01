import { personal, PRIVATE } from "./mode.ts";
import { personalLesson } from "./personal.ts";
import { stripStress } from "../../server/speech-preprocess.mjs";
import { studentFetch } from "./account-client.ts";
import { local as localStorage } from "./storage.ts";
import { validatedBoard } from "./board.ts";
import type { BoardBlock, TutorTurn } from "../ai/types.ts";
import type { LevelId } from "../content/catalog.ts";
import type { EduTopic } from "../modules/schema.ts";

export interface Health {
  ok: boolean;
  provider: string;
  modelReady: boolean;
  speechReady: boolean;
  visionReady?: boolean;
  billingEnabled: boolean;
  message: string;
}

export interface LessonDone {
  say: string;
  spoken?: string;
  practiceFinished?: boolean;
  board: BoardBlock[];
  chips: string[];
  stepLabel: string;
  step?: number;
  exerciseId?: string;
  version?: number;
  phase?: string;
  done: boolean;
  demo: boolean;
  pause: boolean;
  quietMs?: number;
  repeat?: boolean;
  failed?: boolean;
}

export class LessonError extends Error {
  readonly code: "pending" | "rate" | "network" | "bad" | "account" | "access";

  constructor(code: LessonError["code"], message: string) {
    super(message);
    this.name = "LessonError";
    this.code = code;
  }
}

export function apiUrl(base: string, path: string): string {
  return `${base.replace(/\/$/, "")}${path}`;
}

export function browserHwid(): string {
  const key = "airf-hwid";
  const saved = localStorage.getItem(key);
  if (saved && /^[A-Za-z0-9_-]{8,128}$/.test(saved)) return saved;
  const created = crypto.randomUUID().replace(/-/g, "");
  localStorage.setItem(key, created);
  return created;
}

export async function fetchHealth(base: string): Promise<Health | null> {
  if (base === PRIVATE) return personal ? { ok:true, provider:"personal", modelReady:true, speechReady:personal.speech === "local" || personal.speech === "yandex", billingEnabled:false, message:"Свои ключи" } : null;
  try {
    const response = await fetch(apiUrl(base, "/api/health"), { redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const data = (await response.json()) as Health | null;
    if (!data || typeof data.ok !== "boolean" || typeof data.speechReady !== "boolean" ||
        typeof data.billingEnabled !== "boolean" || typeof data.modelReady !== "boolean" ||
        (data.visionReady !== undefined && typeof data.visionReady !== "boolean") || typeof data.message !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

/** Where an outline topic sits in its program; the server uses it when no textbook is attached. */
export interface LessonContext {
  subject?: string;
  level?: string;
  chapter?: string;
  section?: string;
  module?: string;
}

export function lessonContext(context: LessonContext): LessonContext {
  const result: LessonContext = {};
  for (const key of ["subject", "level", "chapter", "section", "module"] as const) {
    const value = context[key]?.trim().slice(0, 240);
    if (value) result[key] = value;
  }
  return result;
}

export async function streamLesson(input: {
  base: string;
  signal: AbortSignal;
  authorization?: string;
  turnId?: string;
  expectedVersion?: number;
  exerciseId?: string;
  study?: { lessonId: string; moduleId: string; topicId: string; moduleTitle: string; moduleTopicCount: number; moduleTopicIds?: string[] };
  address: "ты" | "вы";
  level: LevelId;
  topic: EduTopic;
  context?: LessonContext;
  history: TutorTurn[];
  userText: string;
  step: number;
  plan?: boolean;
  resumeNote?: string;
  onPhrase?: (text: string) => void;
  onToken: (chunk: string) => void;
}): Promise<LessonDone> {
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(105_000)]);
  if (input.base === PRIVATE) return personalLesson(input,signal);
  let response: Response;
  try {
    response = await studentFetch(input.base, apiUrl(input.base, "/api/lesson"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(input.authorization ? { Authorization: input.authorization } : {}),
      },
      body: JSON.stringify({
        study: input.study, turnId: input.turnId, expectedVersion: input.expectedVersion, exerciseId: input.exerciseId,
        address: input.address,
        level: input.level,
        topic: {
          title: input.topic.title,
          goals: input.topic.goals,
          facts: input.topic.facts,
          questions: input.topic.questions,
        },
        ...(input.context ? { context: lessonContext(input.context) } : {}),
        history: input.history.slice(-8),
        userText: input.userText,
        step: input.step,
        plan: input.plan === true,
        resumeNote: input.resumeNote ?? "",
      }),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (input.signal.aborted) throw error;
    throw new LessonError("network", "Сервер урока не ответил.");
  }
  if ([401, 403, 409, 429, 503].includes(response.status)) {
    const body = await response.json().catch(() => null) as { error?: string; status?: string } | null;
    if (response.status === 409 && body?.status === "pending") {
      throw new LessonError("pending", "Ход ещё выполняется. Повторите позже.");
    }
    const code = response.status === 401 ? "account" : [403, 409].includes(response.status) ? "access" : "rate";
    throw new LessonError(code, typeof body?.error === "string" ? body.error : "Запрос к уроку отклонён.");
  }
  if (!response.ok || !response.body) throw new LessonError("bad", "Сервер урока не ответил.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done: LessonDone | null = null;
  const take = (block: string) => {
    const name = block.match(/^event: (.+)$/m)?.[1];
    const data = block.match(/^data: (.+)$/m)?.[1];
    if (!name || !data) return;
    const parsed = JSON.parse(data) as ({ text?: unknown } & LessonDone) | null;
    if (name === "error" || done) throw new LessonError("bad", "Ход не подтверждён.");
    if (name !== "done") return;
    if (!parsed || typeof parsed.say !== "string" || parsed.say.length > 2000 || /reasoning_content|<\/?think/i.test(parsed.say) || typeof parsed.stepLabel !== "string" ||
        [parsed.done, parsed.demo, parsed.pause].some((flag) => typeof flag !== "boolean")) {
      throw new LessonError("bad", "Сервер вернул ошибочный ответ урока.");
    }
    done = {
      say: parsed.say,
      spoken: typeof parsed.spoken === "string" && parsed.spoken.length <= 2000 && stripStress(parsed.spoken) === parsed.say ? parsed.spoken : undefined,
      exerciseId: typeof parsed.exerciseId === "string" ? parsed.exerciseId : undefined,
      version: Number.isSafeInteger(parsed.version) ? parsed.version : undefined,
      board: validatedBoard(parsed.board),
      chips: Array.isArray(parsed.chips) ? parsed.chips.filter((chip) => typeof chip === "string" && chip.trim()) : [],
      stepLabel: parsed.stepLabel,
      step: Number.isSafeInteger(parsed.step) ? parsed.step : undefined,
      phase: typeof parsed.phase === "string" ? parsed.phase : undefined,
      done: parsed.done,
      practiceFinished: parsed.practiceFinished === true && parsed.phase === "итог",
      demo: parsed.demo,
      pause: parsed.pause,
      repeat: parsed.repeat === true,
      quietMs: parsed.quietMs === 60_000 ? 60_000 : undefined,
      failed: parsed.failed === true,
    };
  };
  let size = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      size += step.value.byteLength;
      if (size > 128_000) throw new LessonError("bad", "Ответ слишком большой.");
      buffer += decoder.decode(step.value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) take(block);
    }
    const result = done as LessonDone | null;
    if (!result || buffer.trim()) throw new LessonError("network", "Ответ оборвался.");
    if (!result.failed && !result.pause && !result.repeat && !result.demo) {
      if (input.onPhrase) input.onPhrase(result.spoken ?? result.say);
      else input.onToken(result.say);
    }
    return result;
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

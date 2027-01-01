import type { LevelId } from "../content/catalog.ts";
import type { EduTopic } from "../modules/schema.ts";

export type ModelId = "demo" | "gigachat" | "deepseek" | "yandexgpt";

export type BoardBlock =
  | { type: "kicker"; text: string }
  | { type: "title"; text: string }
  | { type: "text"; text: string }
  | { type: "note"; text: string }
  | { type: "equation"; lines: string[] }
  | { type: "steps"; items: { label: string; text: string; state?: "wait" | "now" | "done" }[] }
  | { type: "tokens"; caption?: string; items: { label: string; tone: "clay" | "lamp" | "pine" | "ink" }[] }
  | { type: "choice"; prompt: string; options: string[]; icons?: string[] }
  | { type: "fill"; prompt: string; kind: "letter" | "number" }
  | { type: "mail"; from: string; subject: string; body: string }
  | { type: "result"; ok: boolean; text: string };

export interface TutorTurn {
  role: "user" | "tutor";
  exercise?: string;
  text: string;
}

export interface TutorContext {
  sessionId: string;
  profileId: string;
  level: LevelId;
  subjectId: string;
  lessonId: string;
  history: TutorTurn[];
  userText: string;
  topic?: EduTopic;
  step?: number;
  address?: "ты" | "вы";
}

export interface TutorReply {
  say: string;
  board: BoardBlock[];
  chips: string[];
  stepLabel: string;
  done: boolean;
}

export interface TutorAdapter {
  readonly id: ModelId;
  readonly title: string;
  /** false — контур не подключён, сетевой вызов делать нельзя. */
  readonly ready: boolean;
  reply(ctx: TutorContext): Promise<TutorReply>;
  reset(sessionId: string): void;
}

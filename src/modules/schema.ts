import type { BoardBlock } from "../ai/types.ts";

/** Открытый формат модуля AI Репетитор.РФ. Версия 1. */
import { MODULE_FORMAT, validModule } from "../../server/module-schema.mjs";
export { MODULE_FORMAT };

export interface EduTopic {
  id: string;
  title: string;
  keywords: string[];
  goals: string[];
  questions: string[];
  facts: string[];
  boardTitle: string;
  boardLines: string[];
}

export interface EduParagraph {
  id: string;
  title: string;
  topics: EduTopic[];
}

export interface EduChapter {
  id: string;
  title: string;
  paragraphs: EduParagraph[];
}

export interface EduModule {
  revision?: string;
  outline?: boolean;
  format: typeof MODULE_FORMAT;
  version: 1;
  id: string;
  title: string;
  /** true — учебный пример прототипа, не официальная программа. */
  demo: boolean;
  level: string;
  subject: string;
  category: "school" | "college" | "university" | "custom";
  sourceNote: string;
  chapters: EduChapter[];
}

export interface TopicHit {
  topic: EduTopic;
  chapterTitle: string;
  paragraphTitle: string;
  score: number;
}

export function isEduModule(value: unknown): value is EduModule {
  return validModule(value);
}

/** A topic without facts is taught from the program outline, without an attached textbook. */
export function outlineOnly(topic: EduTopic): boolean {
  return !topic.facts.some(fact => fact.trim());
}

export function topicBoard(topic: EduTopic, step: number, total: number): BoardBlock[] {
  const blocks: BoardBlock[] = [
    { type: "kicker", text: topic.goals[0] ? `Цель · ${topic.goals[0]}` : "Тема урока" },
    { type: "title", text: topic.title },
  ];
  if (topic.boardLines?.length) {
    blocks.push({ type: "equation", lines: [topic.boardTitle, ...topic.boardLines] });
  }
  if (topic.facts.length) {
    blocks.push({
      type: "steps",
      items: topic.facts.slice(0, 3).map((fact, index) => ({
        label: String(index + 1),
        text: fact,
        state: index < step ? "done" : index === step ? "now" : "wait",
      })),
    });
  }
  const question = topic.questions[Math.min(step, Math.max(topic.questions.length - 1, 0))];
  if (question) blocks.push({ type: "text", text: question });
  blocks.push({
    type: "note",
    text: total > 0 ? `Вопрос ${Math.min(step + 1, total)} из ${total}` : "Короткий разбор",
  });
  return blocks;
}

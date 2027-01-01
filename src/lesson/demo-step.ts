import type { LevelId } from "../content/catalog.ts";
import type { EduTopic } from "../modules/schema.ts";
import { teach } from "../ai/teach.ts";
import type { TutorReply } from "../ai/types.ts";

function stems(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9]+/i)
    .filter((word) => word.length >= 4)
    .map((word) => word.slice(0, 4));
}

function overlaps(left: string[], right: string[]): boolean {
  return left.some((word) => right.some((other) => word === other || word.startsWith(other) || other.startsWith(word)));
}

/** Демо не листает вопросы, пока в ответе нет слов текущего факта или вопроса. */
export function answerMovesDemo(topic: EduTopic, step: number, userText: string): boolean {
  const trimmed = userText.trim();
  if (!trimmed || step >= topic.questions.length) return false;
  if (topic.id === "solve" && topic.title === "Уравнение 2x + 6 = 14") {
    const answer = trimmed.toLowerCase().replace(/^[хx]\s*=\s*/, "").replace(",", ".");
    if (step === 1) return /^4(?:\.0+)?$/.test(answer) || answer === "четыре";
    return /^(?:6|шесть)$|(?:убрать|вычесть) (?:6|шесть)/.test(answer);
  }
  const fact = topic.facts[step] ?? "";
  const question = topic.questions[step] ?? "";
  const keywords = topic.keywords.join(" ");
  return overlaps(stems(trimmed), stems(`${fact} ${question} ${keywords}`));
}

export function demoTurn(
  topic: EduTopic,
  step: number,
  userText: string,
  address: "ты" | "вы",
  level: LevelId,
): { step: number; reply: TutorReply } {
  const advance = answerMovesDemo(topic, step, userText);
  const next = advance ? step + 1 : step;
  const reply = teach(topic, next, address, level);
  if (userText.trim() && !advance && step < topic.questions.length) {
    reply.say = `Пока не вижу ответа на этот вопрос. ${reply.say}`;
    reply.done = false;
  }
  return { step: next, reply };
}

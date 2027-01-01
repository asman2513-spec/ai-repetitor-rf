import { createHash } from "node:crypto";
import { AccountError } from "./accounts.mjs";
import { topicCard } from "./prompt.mjs";

// A closed course uses only server-owned questions, answers and feedback.
const math = {
  title: "Уравнение 2x + 6 = 14",
  goals: ["Решить и проверить линейное уравнение."],
  facts: ["Одно и то же число можно вычесть из обеих частей равенства.", "Чтобы найти неизвестный множитель, раздели произведение на известный множитель."],
  questions: ["Какое число нужно вычесть из обеих частей?", "Сколько останется справа?", "Чему равен x?", "Сколько получится слева при подстановке x?"],
  answers: [6, 8, 4, 14],
};
export function prepareCourse(body) {
  if (!body.study) return;
  body.verified = body.study.moduleId === "demo-math-7";
  if (body.verified) {
    if (body.study.topicId !== "solve") throw new AccountError(422, "Неизвестная тема курса.");
    body.topic = topicCard(math);
    Object.assign(body.study, { moduleTitle: "Математика, 7 класс", moduleTopicIds: ["solve"], moduleTopicCount: 1 });
  }
  body.study.revision = createHash("sha256").update(JSON.stringify(body.verified ? math : topicCard(body.topic))).digest("hex");
}
export function gradeCourse(step, answer, intent, exercise) {
  const attempt = !!exercise && intent === "answer" && !!answer.trim();
  const normalized = answer.trim().replace(",", ".").replace(/^[хx]\s*=\s*/i, "");
  const correct = attempt && /^\d+(?:\.0+)?$/.test(normalized) && Number(normalized) === math.answers[step];
  const next = step + Number(correct);
  const done = next === math.questions.length;
  const prompt = math.questions[next];
  const help = intent === "hint" || (attempt && !correct);
  const prefix = correct ? "Верно. " : help ? math.facts[step < 2 ? 0 : 1] + " " : "";
  return { verdict: correct ? "correct" : attempt ? "incorrect" : "ungraded", done,
    phase: done ? "итог" : "задания", say: done ? "Проверка совпала. Уравнение решено!" : prefix + prompt,
    board: done ? [] : [{ type: "fill", prompt, kind: "number" }] };
}

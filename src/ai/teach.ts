import type { LevelId } from "../content/catalog.ts";
import { topicBoard, type EduTopic } from "../modules/schema.ts";
import type { TutorReply } from "./types.ts";

export function teach(topic: EduTopic, step: number, address: "ты" | "вы", level: LevelId): TutorReply {
  const total = Math.max(topic.questions.length, 1);
  const index = Math.min(step, total - 1);
  const question = topic.questions[index] ?? "Перескажи тему своими словами.";
  const you = address === "вы" ? "Скажите" : "Скажи";
  const hint = level === "starter" ? " Опирайся на факты на доске." : "";
  const deeper = level === "advanced" && topic.goals[0] ? ` Цель шага: ${topic.goals[0]}.` : "";
  const done = step >= total;
  return {
    say: done
      ? "Тема на сегодня закрыта. Можем взять следующий параграф в этом модуле."
      : `${you}: ${question}${hint}${deeper}`,
    board: done
      ? [
          { type: "title", text: topic.title },
          { type: "result", ok: true, text: "Вопросы этой темы пройдены. Место сохранено." },
        ]
      : topicBoard(topic, index, total),
    chips: done ? ["Ещё раз эту тему"] : ["Повтори", "Не знаю, подскажи"],
    stepLabel: done ? "Тема пройдена" : `Вопрос ${index + 1} из ${total}`,
    done,
  };
}

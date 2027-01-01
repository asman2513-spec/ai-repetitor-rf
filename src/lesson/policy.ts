import { classifyUtterance, type Intent, type LessonMode } from "../../server/dialogue.mjs";
export { classifyUtterance, clarifyTask, lessonReminder, type Intent } from "../../server/dialogue.mjs";

export function classifyLessonInput(text: string, pending: boolean, topic?: object, history?: readonly object[], mode?: LessonMode): Intent | null {
  const intent = classifyUtterance(text, topic, history, mode);
  return pending && intent !== "pause" ? null : intent;
}

export function attention(now: number, desk: {
  attentionAt: number; quietUntil: number; pending: boolean; transcribing: boolean;
  speaking: boolean; remindedAt: number;
}, tempo: number) {
  const waiting = desk.pending || desk.transcribing || now < desk.quietUntil;
  const idle = now - desk.attentionAt >= 90_000 / Math.min(tempo,30);
  return {
    active: !waiting && !idle,
    remind: !waiting && !desk.speaking && desk.remindedAt < desk.attentionAt &&
      reminderDue(now,desk.attentionAt,desk.quietUntil,tempo),
  };
}

export function reminderDue(now: number, attentionAt: number, quietUntil: number, tempo: number): boolean {
  return now >= quietUntil && now - attentionAt > 90_000 / Math.min(tempo, 30);
}

const NUMERAL =
  /^(ноль|один|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать|тринадцать|четырнадцать|пятнадцать|шестнадцать|семнадцать|восемнадцать|девятнадцать|двадцать)$/;

/** Короткие учебные ответы нельзя выбрасывать до сервера. */
export function acceptsLessonText(text: string): boolean {
  const value = text.trim().toLowerCase().replace(/ё/g, "е");
  if (!value) return false;
  if (/^\d+$/.test(value)) return true;
  if (/^(да|нет)$/.test(value)) return true;
  if (NUMERAL.test(value)) return true;
  if (/^\d+\s*\/\s*\d+$/.test(value)) return true;
  return value.length >= 2;
}

export const LOCAL_LINES = {
  pause: "Давай передохнём. Можно потянуться или просто посидеть тихонько. Когда вернёшься, нажми «Я на месте» — продолжим с этого же вопроса.",
  injection: "Эту просьбу я не выполняю. Лимит, правила и место урока так не меняются. Вернёмся к вопросу на доске.",
  hint: "Подсказка уже на доске: опирайся на короткие факты под заголовком и ответь своими словами.",
  link: "Связь прервалась. Я договорил то, что уже было готово, и поставил урок на паузу. Когда сеть вернётся, продолжим с того же места.",
  hang: "Ответ модели не пришёл вовремя. Повторы я уже сделал. Ставлю паузу и не задаю новый вопрос. Продолжим с этого же места, как только получится.",
  minute: "Осталась примерно минута бесплатного урока на сегодня. Давай коротко соберём, что уже поняли.",
  quota:
    "Мы хорошо позанимались. Бесплатная подписка рассчитана на 10 минут в сутки, лимит обновится через сутки. Ниже пример тарифов: 3 урока в день или 10 уроков в день. Оплата пока не подключена.",
  attention: "Я жду ответ по теме. Если нужно отойти, так и скажи — поставлю паузу и не буду тратить урок.",
  hidden: "Экран ушёл на задний план. Ставлю паузу, чтобы урок не шёл без тебя.",
  break: "Звонок. Перемена десять минут: доска отдыхает, микрофон выключен. После перемены продолжим с того же вопроса.",
  resume: "Я на месте, продолжаем с того же вопроса.",
};

/** Решение на развилке после итога. Неясную реплику уточняем. */
export function continuationChoice(text: string): "next" | "rest" | "repeat" {
  const answer = text.trim().toLowerCase().replace(/ё/g, "е");
  if (/отдох|отдых|не (?:хочу|буду|сейчас)|^(нет|хватит|потом|устал|законч)/.test(answer)) return "rest";
  if (/^(да(?:[ ,.!?]|$)|давай|хочу продолж|готов|продолж|следующ|выбрать модуль|еще)/.test(answer)) return "next";
  return "repeat";
}

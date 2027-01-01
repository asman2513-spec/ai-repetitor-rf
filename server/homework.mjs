import { healthBody, streamCompletion } from "./providers.mjs";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { redact } from "./privacy.mjs";

const READY =
  /скажи ответ|напиши ответ|дай ответ|реши за меня|просто реши|готовое решение|напиши решение|какой ответ|скажи решение/;

export function wantsReadyAnswer(text) {
  return READY.test(String(text ?? "").toLowerCase().replace(/ё/g, "е"));
}

export const GUIDE_LINE =
  "Готовый ответ я не скажу. Прочитай условие и назови, что уже известно. Какой первый шаг ты видишь?";

export function homeworkSystem() {
  return [
    "Ты ведёшь продлёнку «AI Репетитор.РФ»: домашнее задание.",
    "Никогда не давай готовый ответ, полное решение, итоговую формулу с подставленными числами и верный вариант целиком.",
    "Если ученик просит «просто скажи ответ» или «реши за меня», откажи и задай один наводящий вопрос.",
    "Веди так: что дано, какой шаг первый, что получилось у ученика, где ошибка.",
    "Коротко, по-русски, одно-три предложения. В конце всегда вопрос.",
    'Ответ — JSON: {"say":"...","struggles":"где застрял или пусто","done":false,"verdict":"ungraded"}.',
    "verdict: correct или incorrect для проверяемого ответа, ungraded для условия, просьбы о подсказке и непроверяемой реплики.",
    "done=true только когда ученик сам дошёл до верного результата и ты это проверил вопросом, не подставив ответ.",
  ].join("\n");
}

export async function cleanPhoto(dataUrl, signal) {
  const type = /^data:image\/(jpeg|png|webp);base64,/.exec(dataUrl)?.[1];
  if (!type || dataUrl.length > 5_500_000) throw new Error("format");
  const bytes = Buffer.from(dataUrl.split(",")[1], "base64");
  return new Promise((resolve, reject) => {
    const worker = execFile("/usr/bin/python3", ["-I", fileURLToPath(new URL("./photo.py", import.meta.url)), type],
      { signal, timeout: 6000, env: {}, maxBuffer: 4_000_000, encoding: "buffer" },
      (error, jpeg) => error ? reject(new Error("format")) : resolve("data:image/jpeg;base64," + jpeg.toString("base64")));
    worker.stdin.on("error", () => {});
    worker.stdin.end(bytes);
  });
}

export async function readHomeworkPhoto(env, dataUrl, fetchImpl, signal, student, report) {
  if (!healthBody(env).visionReady)
    return { ok: false, message: "Модель зрения DeepSeek не настроена. Напечатайте условие." };
  let image;
  try { image = await cleanPhoto(dataUrl, signal); }
  catch { return { ok: false, invalid: true, message: "Не удалось безопасно прочитать фото. Выберите JPEG, PNG или WebP до 12 Мп." }; }
  try {
    const content = [
      { type: "text", text: "Перепиши только условие задания без имён, контактов и решения." },
      { type: "image_url", image_url: { url: image } },
    ];
    const raw = await streamCompletion(env, [{ role: "user", content }], fetchImpl, signal, "photo", report);
    if (/reasoning_content|<\/?think|^\s*[{[]/i.test(raw)) throw new Error();
    return { ok: true, text: redact(raw, student).trim().slice(0, 1200) };
  } catch {
    return { ok: false, message: "DeepSeek не принял изображение или модель не поддерживает фото. Введите условие текстом." };
  }
}

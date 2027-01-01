import { strFromU8, Unzip, UnzipInflate } from "fflate";
import { MODULE_FORMAT, type EduModule } from "./schema.ts";

const TEXT_LIMIT = 12_000;

export function moduleFromPlain(title: string, raw: string, markdown: boolean): EduModule {
  const text = raw.replace(/\u0000/g, " ").trim().slice(0, TEXT_LIMIT);
  if (text.length < 20) throw new Error("В файле слишком мало текста, чтобы вести урок.");
  const chunks = markdown ? splitMarkdown(text) : splitPlain(text);
  return {
    format: MODULE_FORMAT,
    version: 1,
    id: `custom-${hash(title + raw)}`,
    title,
    demo: false,
    level: "свой материал",
    subject: title,
    category: "custom",
    sourceNote: `Личный файл. Рассмотрено ${text.length} из ${raw.length} знаков. Выбрано фрагментов — ${chunks.length}. Хранится на этом устройстве.`,
    chapters: [
      {
        id: "own",
        title: "Своя методичка",
        paragraphs: chunks.map((chunk, index) => ({
          id: `p${index + 1}`,
          title: chunk.title,
          topics: [
            {
              id: `t${index + 1}`,
              title: chunk.title,
              keywords: keywords(chunk.title + " " + chunk.body),
              goals: ["Разобрать этот фрагмент своими словами."],
              questions: questions(chunk.body),
              facts: facts(chunk.body),
              boardTitle: chunk.title,
              boardLines: facts(chunk.body).slice(0, 3),
            },
          ],
        })),
      },
    ],
  };
}

export function textFromDocx(buffer: Uint8Array): string {
  if (buffer.length > 12_000_000) throw new Error("DOCX больше 12 МБ.");
  let entries = 0, size = 0, found = false, complete = false;
  const parts: Uint8Array[] = [];
  const zip = new Unzip(file => {
    if (++entries > 1024) throw new Error("Слишком много частей DOCX.");
    if (file.name !== "word/document.xml") return;
    if (found || (file.originalSize ?? 0) > 4_000_000) throw new Error("Недопустимый размер документа.");
    found = true;
    file.ondata = (error, bytes, final) => {
      if (error || (size += bytes.length) > 4_000_000) throw new Error("Не удалось распаковать DOCX в пределах 4 МБ.");
      parts.push(bytes);
      complete = final;
    };
    file.start();
  });
  zip.register(UnzipInflate);
  for (let pos = 0; pos < buffer.length; pos += 2048) zip.push(buffer.subarray(pos, pos + 2048), pos + 2048 >= buffer.length);
  if (!complete) throw new Error("Нет полного текста DOCX.");
  const xml = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { xml.set(part, offset); offset += part.length; }
  const text = strFromU8(xml);
  if (/<!DOCTYPE|<!ENTITY|\0/i.test(text)) throw new Error("Неподдерживаемый XML.");
  return text
    .replace(/<w:p[ >]/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
}

function splitMarkdown(text: string): { title: string; body: string }[] {
  const parts = text.split(/\n(?=#{1,3} )/);
  const chunks = parts
    .map((part) => {
      const lines = part.trim().split("\n");
      const title = lines[0]?.replace(/^#{1,3}\s*/, "").trim() || "Фрагмент";
      const body = lines.slice(1).join("\n").trim() || title;
      return { title: title.slice(0, 150), body };
    })
    .filter((part) => part.body.length > 10);
  return chunks.length ? chunks.slice(0, 12) : splitPlain(text);
}

function splitPlain(text: string): { title: string; body: string }[] {
  const blocks = text
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => block.length > 20);
  const source = blocks.length ? blocks : [text];
  return source.slice(0, 8).map((block, index) => ({
    title: block.split("\n")[0]?.slice(0, 80) || `Фрагмент ${index + 1}`,
    body: block,
  }));
}

function facts(body: string): string[] {
  const lines = body
    .split(/(?<=[.!?])\s+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 15)
    .slice(0, 4).map(line => line.slice(0, 240));
  return lines.length ? lines : [body.slice(0, 180)];
}

function questions(body: string): string[] {
  const lead = facts(body)[0] ?? body.slice(0, 180);
  return [
    "Перескажи своими словами главную мысль этого фрагмента.",
    `Что здесь самое важное: ${lead.slice(0, 140)}?`,
    "Приведи один пример, где это пригодится.",
  ];
}

function keywords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/ё/g, "е")
    .split(/[^a-zа-я0-9+-]+/i)
    .filter((word) => word.length > 4 && word.length <= 60);
  return [...new Set(words)].slice(0, 12);
}

function hash(value: string): string {
  let sum = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    sum ^= value.charCodeAt(index);
    sum = Math.imul(sum, 16777619);
  }
  return (sum >>> 0).toString(36);
}

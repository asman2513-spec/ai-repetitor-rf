import { createHash } from "node:crypto";

import { validModule, titleLimit, MODULE_FORMAT } from "./module-schema.mjs";
import { preschoolOutline } from "./preschool.mjs";
import { factSentences, FACTS_PER_TOPIC } from "./topic-facts.mjs";

const HEADING =
  /^(?:раздел|глава|тема|урок|параграф|§)\s*[\d.]*[.)]?\s+\S+|^\d{1,2}(?:\.\d{1,2})+\s+\S+/i;

function slug(text) {
  return createHash("sha1").update(text).digest("hex").slice(0, 10);
}

function normalized(value, limit = titleLimit) {
  return String(value ?? "").replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, limit).trimEnd().toWellFormed();
}

function clean(line) {
  return line.replace(/\s+/g, " ").trim().slice(0, 140);
}

export function headingsFromText(text) {
  const found = [];
  for (const raw of String(text).split(/\n+/)) {
    const line = clean(raw);
    if (line.length < 6 || line.length > 140) continue;
    if (HEADING.test(line)) found.push(line);
  }
  return [...new Set(found)].slice(0, 80);
}

const titleOf = heading => typeof heading === "string" ? heading : heading.title;

function isChapter(line) {
  return /^(раздел|глава)(?:\s|\d|$)/i.test(line);
}

const major = /^(тематическое планирование|поурочное планирование|содержание обучения|планируемые результаты.*|предметные результаты|перечень \(кодификатор\).*)\s*\d*$/i;
const gradeLine = /^(\d{1,2})\s*(?:-?й\s+)?класс\s*\d*\.?$/i;

function cells(line) {
  const found = [];
  for (const match of line.matchAll(/\S+(?: {1,2}\S+)*/g)) found.push({ start: match.index, text: match[0] });
  return found;
}

// The "Программное содержание" and activity columns of a thematic table row.
// A cell belongs to a column only if it starts where that column started in the row line,
// so wrapped names, page footers and footnotes are not mixed into the content.
function rowColumns(line, from) {
  const rest = cells(line.slice(from)).map(cell => ({ start: cell.start + from, text: cell.text }));
  const columns = { content: rest[0]?.start ?? -1, activity: rest[1]?.start ?? -1, contentText: [], activityText: [] };
  if (rest[0]) columns.contentText.push(rest[0].text);
  for (const cell of rest.slice(1)) columns.activityText.push(cell.text);
  return columns;
}

function collect(columns, line) {
  if (!columns || columns.content < 0) return;
  for (const cell of cells(line)) {
    if (Math.abs(cell.start - columns.content) <= 3) {
      const width = columns.activity > cell.start ? columns.activity - cell.start - 1 : Infinity;
      columns.contentText.push(cell.text.slice(0, width).trim());
    } else if (cell.start > columns.content + 3) {
      if (columns.activity < 0) columns.activity = cell.start;
      if (Math.abs(cell.start - columns.activity) <= 3) columns.activityText.push(cell.text);
    }
  }
}

function tableHeadings(lines) {
  const headings = [];
  let columns = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Column widths vary even between pages of one PDF. The hour count
    // separates the name (sometimes wrapped) from the explanatory columns.
    const row = line.match(/^\s*(\d+(?:\.\d+)*\.?)\s+(.+?)\s{2,}(\d+)\s*(?:\s|$)/);
    if (!row) {
      const chapter = line.trim().match(/^(?:Раздел\s+)?(\d+\.\s+\D.+)$/i);
      if (chapter && !/\s{3,}/.test(chapter[1])) {
        headings.push("Раздел " + chapter[1].replace(/(?<=[а-я])\s*\d+$/i, ""));
        columns = null;
      } else if (/^\s*(?:итого|всего|общее количество)/i.test(line)) columns = null;
      else collect(columns, line);
      continue;
    }
    let title = row[2].trim();
    const boundary = row[0].lastIndexOf(row[3]);
    columns = rowColumns(line, row[0].length);
    while (i + 1 < lines.length) {
      const continuation = lines[i + 1];
      const cell = continuation.slice(0, boundary).trim();
      if (!cell || !/^\s+\S/.test(continuation) || /^(?:\d+(?:\.\d+)*[.)]?\s|Раздел\s+\d)/i.test(cell)) break;
      title += " " + cell;
      collect(columns, continuation);
      i++;
    }
    headings.push({
      title: row[1] + " " + title.replace(/\s+/g, " ").replace(/- (?=[а-я])/g, "-").replace(/(?<=[а-я])\d+$/i, ""),
      columns,
    });
  }
  return headings.map(heading => typeof heading === "string" ? heading : {
    title: heading.title,
    facts: factSentences(heading.columns.contentText.join(" ")).slice(0, FACTS_PER_TOPIC),
    // Activity cells can be merged across rows, so only whole sentences are kept.
    tasks: factSentences(heading.columns.activityText.join(" "))
      .filter(task => /^[А-ЯЁA-Z«]/.test(task) && /[.!?»)]$/.test(task)).slice(0, 3),
  });
}

function schoolHeadings(text, grade) {
  const lines = text.replace(/\r/g, "").split("\n");
  const sections = new Map();
  const groupedByGrade = grade && lines.some(line => gradeLine.test(line.trim()));
  let section = "outline";
  let selected = !groupedByGrade;
  for (const line of lines) {
    const trimmed = line.trim().replace(/\s+/g, " ");
    if (major.test(trimmed) && !trimmed.includes("..")) {
      section = trimmed.toLowerCase().replace(/\s*\d+$/, "");
      selected = !groupedByGrade;
      continue;
    }
    const match = gradeLine.exec(trimmed);
    if (match) {
      selected = !grade || grade === match[1];
      continue;
    }
    if (!trimmed || /^\d+$/.test(trimmed) || !selected || !section || /Федеральная рабочая программа\s*\|/i.test(trimmed)) continue;
    if (!sections.has(section)) sections.set(section, []);
    sections.get(section).push(line);
  }
  const thematic = sections.get("тематическое планирование") || [];
  const table = tableHeadings(thematic);
  if (table.filter(line => !isChapter(titleOf(line))).length >= 2) return table;
  const named = headingsFromText(thematic.join("\n"));
  if (named.some(line => !isChapter(line))) return named;
  const lessons = headingsFromText((sections.get("поурочное планирование") || []).join("\n"));
  if (lessons.length) return lessons;
  const content = sections.get("содержание обучения") || [];
  const names = content.map(line => line.trim()).filter(line =>
    /^[А-ЯЁ]/.test(line) && line.length >= 4 && line.length < 90 && !/[,:;]$|\.{2,}/.test(line)
  );
  if (names.length) return [...new Set(names)];
  return headingsFromText((sections.get("outline") || []).join("\n"));
}

function topicCount(chapters) {
  return chapters.reduce((sum, chapter) => sum + chapter.paragraphs.reduce((n, p) => n + p.topics.length, 0), 0);
}

export function moduleFromOutline(meta, text) {
  const preschool = meta.preschool && meta.level?.startsWith("ДО,") ? preschoolOutline(meta, text) : null;
  const grade = meta.level?.match(/(\d+)\s*класс/i)?.[1];
  const headings = preschool?.headings ?? schoolHeadings(text, grade);
  if (headings.length < 2) return null;
  const chapters = [];
  const id = normalized(meta.id, 40) || "program";
  const used = new Set([id]);
  function unique(key) {
    const hash = slug(key);
    let candidate = hash;
    for (let n = 2; used.has(candidate); n++) candidate = hash + "-" + n;
    used.add(candidate);
    return candidate;
  }
  let current = null;
  const ensure = () => {
    if (!current) {
      current = { id: unique(`${id}:intro`), title: "Раздел", paragraphs: [] };
      chapters.push(current);
    }
    return current;
  };
  let withFacts = 0;
  for (const item of headings) {
    const raw = titleOf(item);
    const heading = normalized(raw);
    if (!heading) continue;
    if (isChapter(heading)) {
      current = {
        id: unique(`${id}:${raw}`),
        title: heading,
        paragraphs: [{ id: unique(`${id}:${raw}:p`), title: "Темы", topics: [] }],
      };
      chapters.push(current);
      continue;
    }
    const chapter = ensure();
    if (!chapter.paragraphs[0]) chapter.paragraphs.push({ id: unique(`${chapter.id}:p`), title: "Темы", topics: [] });
    const facts = (typeof item === "string" ? [] : item.facts ?? [])
      .map(fact => normalized(fact, titleLimit)).filter(Boolean).slice(0, FACTS_PER_TOPIC);
    const tasks = (typeof item === "string" ? [] : item.tasks ?? [])
      .map(task => normalized(task, titleLimit)).filter(task => task && task !== heading).slice(0, 3);
    if (facts.length) withFacts++;
    chapter.paragraphs[0].topics.push({
      id: unique(`${id}:${raw}`),
      title: heading,
      keywords: heading
        .toLowerCase()
        .replace(/ё/g, "е")
        .split(/[^a-zа-я0-9]+/i)
        .filter((word) => word.length >= 4)
        .slice(0, 6),
      goals: [heading, ...tasks],
      questions: [`Какую мысль темы «${heading}» можешь сказать своими словами?`],
      facts,
      boardTitle: heading,
      boardLines: [],
    });
  }
  const filled = chapters.filter((chapter) => chapter.paragraphs.some((paragraph) => paragraph.topics.length));
  if (!filled.length) return null;
  const module = {
    format: MODULE_FORMAT,
    version: 1,
    id,
    revision: createHash("sha256").update(text || JSON.stringify(headings)).digest("hex"),
    outline: true,
    title: normalized(meta.title) || "Программа",
    demo: false,
    level: normalized(meta.level),
    subject: normalized(meta.subject),
    category: "school",
    sourceNote: normalized([
      withFacts ? `Темы программы. Содержание из файла добавлено к темам: ${withFacts} из ${topicCount(filled)}. Практика без зачёта.`
        : "Темы программы без прикреплённого учебника. Практика без зачёта.",
      preschool?.note, meta.sourceHost && !preschool?.embedded ? `Файл с ${meta.sourceHost}.` : "", meta.sourceNote,
    ].filter(Boolean).join(" "), 2000),
    sourceUrl: normalized(meta.sourceUrl, 2000),
    chapters: filled,
  };
  return validModule(module) ? module : null;
}

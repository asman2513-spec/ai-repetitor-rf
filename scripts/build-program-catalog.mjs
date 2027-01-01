// Canonical input is the versioned JSON itself. IDs are permanent and never renumbered.
import { readFileSync, writeFileSync } from "node:fs";
import { isProgramRow } from "../src/modules/program.ts";

import { moduleFromOutline } from "../server/outline.mjs";
import { isFopFile } from "../server/program-file.mjs";
import { isEduModule } from "../src/modules/schema.ts";

const file = new URL("../public/modules/program-catalog.json", import.meta.url);
const rows = JSON.parse(readFileSync(file, "utf8"));
const ids = new Set();
for (const row of rows) {
  if (!isProgramRow(row) || ids.has(row.id)) throw new Error("Проверьте схему и уникальность ID каталога.");
  ids.add(row.id);
  if (row.access === "download" && (!/\.(?:pdf|docx)(?:$|\?)/i.test(row.url) || row.grade === "all" ||
      !["edsoo.ru","static.edsoo.ru","ds70-makeevka-r897.gosweb.gosuslugi.ru"].includes(new URL(row.url).hostname)))
    throw new Error("Неподдерживаемая загрузка " + row.id);
  if (row.access !== "download") continue;
  const preschool = isFopFile(row.url);
  const number = row.level.match(/(\d+)\s*класс/i)?.[1];
  if (preschool !== row.level.startsWith("ДО,") || (!preschool && number !== row.grade))
    throw new Error("Проверьте класс или возраст " + row.id);
  const text = preschool ? "" : "Содержание обучения\n" + row.grade + " класс\nТема 1. Введение\nТема 2. Практика\n";
  const sample = moduleFromOutline({ ...row, title:row.subject, preschool, sourceNote:"Образец" },text);
  if (!isEduModule(sample) || sample.id !== row.id || sample.level !== row.level)
    throw new Error("Не строится оглавление на образце " + row.id);
}
if (process.argv.includes("--write")) writeFileSync(file, JSON.stringify(rows) + "\n");
console.log("Строк каталога", rows.length, "документов", rows.filter(x => x.access === "download").length);

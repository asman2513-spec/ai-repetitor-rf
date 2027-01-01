import { parseUrl } from "./url.ts";
export interface ProgramRow {
  id: string;
  level: string;
  grade: string;
  subject: string;
  kind: string;
  access: "download" | "open" | "none";
  url: string;
  pageUrl: string;
  source: string;
  bytes: number;
}

export function isProgramRow(value: unknown): value is ProgramRow {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<ProgramRow>;
  const url = parseUrl(String(row.url));
  return /^src-\d{1,5}$/.test(row.id ?? "") && [row.level,row.subject,row.source,row.kind,row.pageUrl].every(x => typeof x === "string" && x.length < 1024) &&
    !!url && url.protocol === "https:" && !url.username && !url.password && ["download","open","none"].includes(row.access ?? "") &&
    Number.isSafeInteger(row.bytes) && (row.bytes ?? -1) >= 0 && /^(?:[1-9]|1[01]|[1-6]-[2-7]|infant|all)$/.test(row.grade ?? "");
}

const PAGE_SIZE = 24;

export function catalogGrades(rows: ProgramRow[]): string[] {
  const keys = [...new Set(rows.map((row) => row.grade))];
  return keys.sort((a, b) => {
    const group = (key: string) => key === "infant" ? 0 : key.includes("-") ? 1 : key === "all" ? 3 : 2;
    return group(a) - group(b) || a.localeCompare(b, "ru", { numeric: true });
  });
}

export function catalogGradeLabel(grade: string): string {
  if (grade === "infant") return "От 2 месяцев до 1 года";
  if (grade === "all") return "Общие программы и материалы";
  if (grade.includes("-")) {
    const end = Number(grade.split("-")[1]);
    return `${grade.replace("-", "–")} ${end >= 2 && end <= 4 ? "года" : "лет"}`;
  }
  return `${grade} класс`;
}

export function initialCatalogGrade(grade: string, profileId?: string): string {
  if (/^(?:[1-9]|1[01]|[1-6]-[2-7]|infant|all)$/.test(grade)) return grade;
  return profileId === "preschool" ? "4-5" : "5";
}

export function programPage(rows: ProgramRow[], grade: string, page: number) {
  const matching = rows.filter((row) => row.grade === grade);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const index = Math.max(0, Math.min(page, pages - 1));
  return { rows: matching.slice(index * PAGE_SIZE, (index + 1) * PAGE_SIZE), pages, index };
}

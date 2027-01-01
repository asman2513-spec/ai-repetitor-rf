import { isEduModule, type EduModule } from "./schema.ts";
import { moduleFromPlain, textFromDocx } from "./import-text.ts";

async function parse(file: File, start: number): Promise<EduModule> {
  const name = file.name.replace(/\.[^.]+$/, "").slice(0,120) || "Своя методичка";
  const ext = file.name.split(".").pop()?.toLowerCase();
  const data = await file.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const hash = [...digest].map(n => n.toString(16).padStart(2, "0")).join("");
  const id = "custom-" + hash + "-" + start;
  if (ext === "json") {
    if (data.byteLength > 1_000_000) throw new Error("JSON больше 1 МБ.");
    const module = JSON.parse(new TextDecoder().decode(data));
    if (!isEduModule(module)) throw new Error("Проверьте формат, поля и идентификаторы модуля.");
    return { ...module, id, demo: false, category: "custom" };
  }
  let raw = "", pages = "";
  if (ext === "pdf") {
    const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
    const { default: worker } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    GlobalWorkerOptions.workerSrc = worker;
    const options = { data: new Uint8Array(data), isEvalSupported: false, stopAtErrors: true };
    const loader = getDocument(options);
    try {
      const pdf = await loader.promise;
      const last = Math.min(pdf.numPages, start + 11);
      if (start > last) throw new Error("В PDF нет этой страницы.");
      for (let i = start; i <= last; i++) {
        const page = await pdf.getPage(i);
        try {
          const content = await page.getTextContent();
          raw += content.items.map(item => "str" in item ? item.str : "").join(" ") + "\n\n";
          if (raw.length > 500_000) throw new Error("Слишком плотный текст. Разделите PDF.");
        } finally { page.cleanup(); }
      }
      pages = "Страницы " + start + "–" + last + " из " + pdf.numPages + ". ";
    } finally { await loader.destroy(); }
  } else {
    if (ext === "docx") raw = textFromDocx(new Uint8Array(data));
    else if (ext === "txt" || ext === "md") raw = new TextDecoder().decode(data);
    else throw new Error("Нужен файл json, txt, md, pdf или docx.");
    const total = raw.length;
    raw = raw.slice((start - 1) * 12000);
    pages = "Часть " + start + " из " + Math.ceil(total / 12000) + ". ";
  }
  const module = moduleFromPlain(name, raw, ext === "md");
  return { ...module, id, sourceNote: pages + module.sourceNote };
}

self.onmessage = async ({ data }) => {
  try { self.postMessage({ module: await parse(data.file, data.start) }); }
  catch (error) { self.postMessage({ error: error instanceof Error ? error.message : "Ошибка чтения." }); }
};

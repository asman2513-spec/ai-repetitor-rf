import { isEduModule, type EduModule } from "./schema.ts";

export async function moduleFromFile(file: File, start = 1, signal?: AbortSignal): Promise<EduModule> {
  signal?.throwIfAborted();
  if (!file.size || file.size > 12_000_000) throw new Error("Выберите непустой файл до 12 МБ.");
  if (!Number.isSafeInteger(start) || start < 1 || start > 10000) throw new Error("Проверьте номер раздела.");
  const worker = new Worker(new URL("./import-worker.ts", import.meta.url), { type: "module" });
  const deadline = AbortSignal.timeout(20_000);
  const cancel = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    return await new Promise<EduModule>((resolve, reject) => {
      cancel.onabort = () => reject(new Error("Чтение отменено или заняло больше 20 секунд."));
      worker.onerror = () => reject(new Error("Не удалось открыть документ."));
      worker.onmessage = ({ data }) => {
        if (!isEduModule(data.module)) reject(new Error(data.error || "Неверная структура модуля."));
        else resolve(data.module);
      };
      worker.postMessage({ file, start });
    });
  } finally {
    cancel.onabort = null;
    worker.terminate();
  }
}

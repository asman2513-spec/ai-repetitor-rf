// Только автономная демонстрация. Сетевые адаптеры находятся в server/providers.mjs.
import type { TutorAdapter, TutorContext, TutorReply } from "./types.ts";

export async function callModel(
  adapter: TutorAdapter,
  ctx: TutorContext,
  options: { timeoutMs: number; retries: number },
): Promise<TutorReply> {
  let last: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      return await withTimeout(adapter.reply(ctx), options.timeoutMs);
    } catch (error) {
      last = error;
      if (attempt < options.retries) await delay(200 * (attempt + 1));
    }
  }
  throw last instanceof Error ? last : new Error("Модель не ответила.");
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Таймаут модели")), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

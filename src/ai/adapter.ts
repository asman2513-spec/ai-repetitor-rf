// Только автономная демонстрация. Сетевые адаптеры находятся в server/providers.mjs.
import type { ModelId, TutorAdapter } from "./types.ts";
import { DemoTutorAdapter } from "./demo-adapter.ts";
import { DeepSeekAdapter, GigaChatAdapter, YandexGptAdapter } from "./remote-adapters.ts";

const cache = new Map<ModelId, TutorAdapter>();

/** Единая точка, через которую парта просит ответ. Модель подменяется здесь, не в интерфейсе. */
export function createTutorAdapter(id: ModelId): TutorAdapter {
  const existing = cache.get(id);
  if (existing) return existing;
  const adapter =
    id === "gigachat"
      ? new GigaChatAdapter()
      : id === "deepseek"
        ? new DeepSeekAdapter()
        : id === "yandexgpt"
          ? new YandexGptAdapter()
          : new DemoTutorAdapter();
  cache.set(id, adapter);
  return adapter;
}

export function listTutorAdapters(): { id: ModelId; title: string; ready: boolean }[] {
  return (["demo", "deepseek", "gigachat", "yandexgpt"] as const).map((id) => {
    const adapter = createTutorAdapter(id);
    return { id: adapter.id, title: adapter.title, ready: adapter.ready };
  });
}

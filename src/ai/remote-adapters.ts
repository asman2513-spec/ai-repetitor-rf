// Только автономная демонстрация. Сетевые адаптеры находятся в server/providers.mjs.
import type { TutorAdapter, TutorContext, TutorReply } from "./types.ts";

/**
 * Заготовки внешних моделей.
 * Сетевой вызов сознательно не реализован: в прототипе нет сервера и нет ключей.
 * Подключение делается на следующем этапе через серверный контур, чтобы секрет
 * не оказался в браузере. Уникальная обвязка урока и доски здесь не описывается.
 */

function unavailable(title: string): TutorReply {
  return {
    say: `${title} в этом прототипе не подключён. Ключа нет, запрос в модель не уходит. Оставьте демо-сценарий: парта работает без сети.`,
    board: [
      { type: "kicker", text: "Адаптер модели" },
      { type: "title", text: `${title} не подключён` },
      {
        type: "text",
        text: "Интерфейс адаптера уже отделён от парты. Живой вызов появится вместе с серверным контуром.",
      },
    ],
    chips: [],
    stepLabel: "Модель недоступна",
    done: false,
  };
}

export class GigaChatAdapter implements TutorAdapter {
  readonly id = "gigachat" as const;
  readonly title = "GigaChat";
  readonly ready = false;

  reset(): void {}

  async reply(_ctx: TutorContext): Promise<TutorReply> {
    return unavailable(this.title);
  }
}

export class YandexGptAdapter implements TutorAdapter {
  readonly id = "yandexgpt" as const;
  readonly title = "YandexGPT";
  readonly ready = false;

  reset(): void {}

  async reply(_ctx: TutorContext): Promise<TutorReply> {
    return unavailable(this.title);
  }
}

export class DeepSeekAdapter implements TutorAdapter {
  readonly id = "deepseek" as const;
  readonly title = "DeepSeek";
  readonly ready = false;

  reset(): void {}

  async reply(_ctx: TutorContext): Promise<TutorReply> {
    return unavailable(this.title);
  }
}

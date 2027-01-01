import type { LevelId } from "../content/catalog.ts";
import { lessonById } from "../content/catalog.ts";
import { teach } from "./teach.ts";
import { accepted, normalizeSpeech, scriptFor, type LessonScript } from "./scenarios.ts";
import type { TutorAdapter, TutorContext, TutorReply } from "./types.ts";

interface SessionState {
  lessonId: string;
  level: LevelId;
  step: number;
  misses: number;
}

const sessions = new Map<string, SessionState>();

function opening(script: LessonScript, stepIndex: number): TutorReply {
  const step = script.steps[stepIndex];
  if (!step) {
    return {
      say: script.doneSay,
      board: script.doneBoard,
      chips: ["Ещё раз с начала"],
      stepLabel: "Урок пройден",
      done: true,
    };
  }
  return {
    say: step.say,
    board: step.board,
    chips: step.chips,
    stepLabel: `Шаг ${stepIndex + 1} из ${script.steps.length}`,
    done: false,
  };
}

function ensure(ctx: TutorContext): { script: LessonScript; state: SessionState } | null {
  const script = scriptFor(ctx.lessonId, ctx.level);
  if (!script) return null;
  let state = sessions.get(ctx.sessionId);
  if (!state || state.lessonId !== ctx.lessonId || state.level !== ctx.level) {
    state = { lessonId: ctx.lessonId, level: ctx.level, step: 0, misses: 0 };
    sessions.set(ctx.sessionId, state);
  }
  return { script, state };
}

export class DemoTutorAdapter implements TutorAdapter {
  readonly id = "demo" as const;
  readonly title = "Демо-сценарий";
  readonly ready = true;

  reset(sessionId: string): void {
    sessions.delete(sessionId);
  }

  async reply(ctx: TutorContext): Promise<TutorReply> {
    if (ctx.topic && ctx.address) {
      return teach(ctx.topic, ctx.step ?? 0, ctx.address, ctx.level);
    }
    const found = ensure(ctx);
    if (!found) {
      return {
        say: "Этот урок в демо-наборе не найден. Выберите другой в списке парты.",
        board: [{ type: "title", text: "Нет сценария" }, { type: "text", text: "Демо-режим знает только уроки, собранные в прототипе." }],
        chips: [],
        stepLabel: "Демо",
        done: false,
      };
    }
    const { script, state } = found;
    const text = ctx.userText.trim();
    if (!text) return opening(script, state.step);

    const norm = normalizeSpeech(text);
    if (/ещё раз|заново|с начала/.test(norm)) {
      state.step = 0;
      state.misses = 0;
      return opening(script, 0);
    }

    const lesson = lessonById(ctx.lessonId);
    if (/кто ты|как тебя зовут|ты человек|ты робот|какая модель/.test(norm)) {
      const current = opening(script, state.step);
      return {
        ...current,
        say: `Я репетитор AI Репетитор.РФ. Сейчас демо-режим: урок «${lesson?.title ?? "парта"}» идёт по заготовленному сценарию, без GigaChat и без DeepSeek. ${current.say}`,
      };
    }

    if (state.step >= script.steps.length) {
      return opening(script, state.step);
    }

    const step = script.steps[state.step];
    if (!step) return opening(script, state.step);

    if (/подсказ|не знаю|не понял|помоги|help/.test(norm)) {
      return {
        say: step.hint,
        board: [...step.board, { type: "note", text: step.hint }],
        chips: step.chips,
        stepLabel: `Шаг ${state.step + 1} из ${script.steps.length}`,
        done: false,
      };
    }

    if (/повтори/.test(norm)) {
      return opening(script, state.step);
    }

    if (accepted(step, text)) {
      state.step += 1;
      state.misses = 0;
      if (state.step >= script.steps.length) {
        return {
          say: script.doneSay,
          board: script.doneBoard,
          chips: ["Ещё раз с начала"],
          stepLabel: "Урок пройден",
          done: true,
        };
      }
      return opening(script, state.step);
    }

    state.misses += 1;
    return {
      say: `Пока не сходится. ${step.hint}`,
      board: [
        ...step.board,
        { type: "result", ok: false, text: "Ответ не совпал со сценарием. Можно сказать иначе или попросить подсказку." },
      ],
      chips: step.chips,
      stepLabel: `Шаг ${state.step + 1} из ${script.steps.length}`,
      done: false,
    };
  }
}

import { adultInstruction } from "./dialogue.mjs";

const sentences = new Intl.Segmenter("ru", { granularity: "sentence" });

export function phraseStream(publish) {
  return {
    finish(text) {
      for (const { segment } of sentences.segment(text)) if (segment.trim()) publish(segment.trim());
    },
  };
}

export function adultReply(text) {
  return Array.from(sentences.segment(text), ({ segment }) => adultInstruction(segment.trim())).join(" ");
}

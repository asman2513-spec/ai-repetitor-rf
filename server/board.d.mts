import type { BoardBlock } from "../src/ai/types.ts";

export const serviceMarker: RegExp;
export function exerciseBlock(value: unknown): Extract<BoardBlock, { type: "choice" | "fill" }> | null;
export function modelBoard(value: unknown): BoardBlock[];

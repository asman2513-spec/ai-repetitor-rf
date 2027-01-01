export type Intent = "pause" | "injection" | "offtopic" | "hint" | "clarify" | "repeat" | "answer";
export function classifyUtterance(text: string, topic?: object, history?: readonly object[], mode?: LessonMode): Intent;
export function lessonReminder(topic: object, history: readonly object[], step?: number): string;
export function clarifyTask(topic: object, history: readonly object[], step: number): string;
export type LessonMode = "play" | "school" | "adult";
export function lessonMode(student?: { profile_id?: string; profileId?: string; grade?: string } | null): LessonMode;
export function thinkingPause(text: string): boolean;
export function adultInstruction(text: string): string;

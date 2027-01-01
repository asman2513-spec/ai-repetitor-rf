export function normalizeServerUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (trimmed.length > 200 || /[?#\\]/.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    const loopback = ["127.0.0.1", "localhost"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
    if (url.username || url.password || url.pathname !== "/") return null;
    return url.origin;
  } catch {
    return null;
  }
}

// Only the build may add remote API origins. Stored settings cannot extend this list.
export function webServers(configured = ""): string[] {
  return [...new Set(configured.split(",").map(value => value.trim()).filter(value =>
    value.startsWith("https://") && normalizeServerUrl(value) === value))];
}

export function resolveServerUrl(input: { tauri: boolean; saved: string; chosen: boolean; servers?: string[] }): string {
  const saved = input.chosen ? normalizeServerUrl(input.saved) : null;
  if (!saved) return "";
  return input.tauri || input.servers?.includes(saved) ? saved : "";
}

export type LessonRoute = "live" | "offline" | "demo";

/** Демо нельзя включать только потому, что /api/health молчит. */
export function lessonRoute(input: { healthOk: boolean; explicitDemo: boolean }): LessonRoute {
  if (input.explicitDemo) return "demo";
  if (!input.healthOk) return "offline";
  return "live";
}

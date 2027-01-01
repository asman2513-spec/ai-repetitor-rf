export function clientMayReload(input: {
  queuedSpeech: number;
  screen: string;
  accountRole: string;
  formPending: boolean;
}): boolean {
  if (input.queuedSpeech > 0) return false;
  if (input.screen === "desk" || input.screen === "homework") return false;
  if (input.screen === "cabinet" && !input.accountRole) return false;
  if (input.formPending) return false;
  return true;
}

let stopLast: (() => void) | undefined;
export function watchClientVersion(baseUrl: string, currentBuild: string, canReload: () => boolean): () => void {
  stopLast?.();
  let stopped = false;
  const dirty = new Set<EventTarget>();
  function input(event: Event) { if (event.target) dirty.add(event.target); }
  document.addEventListener("input", input, true);
  document.addEventListener("change", input, true);
  let checking = false;
  async function check() {
    if (checking || document.hidden) return;
    checking = true;
    try {
      const response = await fetch(baseUrl + "client-version.json", {
        cache: "no-store", signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return;
      const { buildId } = await response.json();
      if (typeof buildId !== "string" || buildId === currentBuild || document.hidden || !canReload()) return;
      for (const target of dirty) {
        if ((target as Node).isConnected !== false) return;
        dirty.delete(target);
      }
      if (stopped) return;
      const url = new URL(location.href);
      if (url.searchParams.get("build") === buildId) return;
      url.searchParams.set("build", buildId);
      location.replace(url.href);
    } catch {
      // Offline lessons can continue until the next visibility change or timer.
    } finally {
      checking = false;
    }
  }
  void check();
  window.addEventListener("pageshow", check);
  document.addEventListener("visibilitychange", check);
  const timer = window.setInterval(check, 60_000);
  return stopLast = () => {
    stopped = true;
    window.clearInterval?.(timer);
    window.removeEventListener("pageshow", check);
    document.removeEventListener("visibilitychange", check);
    document.removeEventListener("input", input, true);
    document.removeEventListener("change", input, true);
  };
}

import { fetchProgram, ProgramError } from "./program-file.mjs";

// Keep extracted text only. Each card selects its own grade and metadata.
export function programCache(fetchImpl, readText, now, maxActive) {
  const cache = new Map();
  const active = new Map();
  const budget = 32 * 1024 * 1024;
  let bytes = 0;

  function drop(key) {
    bytes -= cache.get(key).size;
    cache.delete(key);
  }

  async function load(url, signal) {
    const file = await fetchProgram(url, fetchImpl, signal);
    signal.throwIfAborted();
    if (!file) return { text: "" };
    const text = await readText(file, signal);
    signal.throwIfAborted();
    const result = { text, source: file.url };
    const size = 2 * (text.length + url.length + file.url.length);
    if (size <= budget) {
      while (cache.size >= 80 || bytes + size > budget) drop(cache.keys().next().value);
      cache.set(url, { result, size, expires: now() + 30 * 60_000 });
      bytes += size;
    }
    return result;
  }

  return async (url, res) => {
    const hit = cache.get(url);
    if (hit && hit.expires > now()) return hit.result;
    if (hit) drop(url);
    let job = active.get(url);
    if (!job) {
      if (active.size >= maxActive) throw new ProgramError(503, "Разбор программ занят. Повторите позже.");
      const controller = new AbortController();
      job = { controller, readers: 0 };
      active.set(url, job);
      job.promise = load(url, controller.signal).finally(() => active.delete(url));
    }
    job.readers++;
    const release = () => {
      if (--job.readers === 0 && active.get(url) === job) job.controller.abort();
    };
    res.once("close", release);
    try { return await job.promise; }
    finally {
      res.off("close", release);
      if (!res.destroyed) release();
    }
  };
}

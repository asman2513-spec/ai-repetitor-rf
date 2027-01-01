import { parseUrl } from "./url.ts";
import { isProgramRow, type ProgramRow } from "./program.ts";

export interface Manifest {
  sources: { id: string; title: string; note: string; links: { title: string; url: string }[] }[];
  demos: { id: string; title: string; file: string; note: string }[];
}

export function createCatalog(base: string, accept: (data:Manifest, rows:ProgramRow[])=>void) {
  let catalogTask: Promise<void> | undefined;
  let state: "idle" | "loading" | "error" | "ready" = "idle";

  function loadCatalog(): Promise<void> {
    if (catalogTask) return catalogTask;
    state = "loading";
    async function get(name: string) {
      const response = await fetch(base + "modules/" + name + ".json", {
        signal: AbortSignal.timeout(10000), redirect: "error",
      });
      if (!response.ok) throw new Error();
      return response.json();
    }
    catalogTask = Promise.all([get("manifest"),get("program-catalog")]).then(([data, rows]: [Manifest, unknown]) => {
      const strings = (...values: unknown[]) => values.every(x => typeof x === "string" && x.length <= 1024);
      if (!Array.isArray(data?.demos) || data.demos.length > 50 || !data.demos.every(d =>
        strings(d.title,d.note,d.id,d.file) && /^modules\/[a-z0-9-]+\.json$/.test(d.file)) ||
        !Array.isArray(data.sources) || data.sources.length > 100 || !data.sources.every(s => strings(s.title,s.note) &&
          Array.isArray(s.links) && s.links.length <= 100 && s.links.every(l => strings(l.title,l.url) && parseUrl(l.url)?.protocol === "https:")) ||
        !Array.isArray(rows) || rows.length > 5000 || !rows.every(isProgramRow) || new Set(rows.map(r => r.id)).size !== rows.length)
        throw new Error();
      accept(data, rows);
      state = "ready";
    }).catch(() => { state = "error"; catalogTask = undefined; });
    return catalogTask;
  }
  return {
    load:loadCatalog,
    get state() { return state; },
    retry() { if (state === "error") state = "idle"; },
  };
}

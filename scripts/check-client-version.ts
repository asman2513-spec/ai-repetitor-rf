import assert from "node:assert/strict";
import { clientMayReload, watchClientVersion } from "../src/app/client-version.ts";

let idle = false;
let tick: () => Promise<void>;
const replacements: string[] = [];
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), { hidden: false }),
  window: Object.assign(new EventTarget(), { setInterval(callback: typeof tick, ms: number) {
    assert.equal(ms, 60000);
    tick = callback;
  } }),
  location: { href: "https://local.test/app/?topic=1", replace: (url: string) => replacements.push(url) },
  fetch: async (url: string, init: RequestInit) => {
    assert.equal(url, "/client-version.json");
    assert.equal(init.cache, "no-store");
    return Response.json({ buildId: "new" });
  },
});
watchClientVersion("/", "old", () => idle);
await new Promise(resolve => setImmediate(resolve));
await tick!();
assert.deepEqual(replacements, []);
idle = true;
await tick!();
assert.deepEqual(replacements, ["https://local.test/app/?topic=1&build=new"]);
assert.equal(clientMayReload({ queuedSpeech: 0, screen: "profile", accountRole: "parent", formPending: false }), true);
assert.equal(clientMayReload({ queuedSpeech: 0, screen: "desk", accountRole: "student", formPending: false }), false);
assert.equal(clientMayReload({ queuedSpeech: 0, screen: "homework", accountRole: "student", formPending: false }), false);
assert.equal(clientMayReload({ queuedSpeech: 1, screen: "welcome", accountRole: "", formPending: false }), false);
assert.equal(clientMayReload({ queuedSpeech: 0, screen: "cabinet", accountRole: "", formPending: false }), false);
assert.equal(clientMayReload({ queuedSpeech: 0, screen: "profile", accountRole: "", formPending: true }), false);

const stop = watchClientVersion("/", "old", () => idle);
document.dispatchEvent(new Event("input"));
await tick!();
stop();
assert.equal(replacements.length, 1);

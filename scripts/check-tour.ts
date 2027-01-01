import assert from "node:assert/strict";
import { showTour, tourNeeded } from "../src/app/tour.ts";

let mounted = false;
let seen = false;
const dialog = {
  innerHTML: "",
  setAttribute() {},
  querySelector() { return { focus() {} }; },
  showModal() { mounted = true; },
  close() { this.onclose(); },
  onclose() {},
  remove() { mounted = false; },
  onclick(_event: unknown) {},
};
Object.assign(globalThis, {
  document: { querySelector: () => mounted ? dialog : null, createElement: () => dialog, body: { append() {} } },
  localStorage: { getItem: () => seen ? "1" : null, setItem: () => { seen = true; } },
});
const click = (name: string) => dialog.onclick({ target: { hasAttribute: (attr: string) => attr === name } });
assert.ok(tourNeeded());
showTour();
for (const word of ["Добро пожаловать", "Кто сегодня", "Что будем изучать", "С какой темы", "микрофон", "Продлёнка", "туалет"]) {
  assert.ok(dialog.innerHTML.includes(word));
  click("data-next");
}
assert.equal(mounted, false);
assert.equal(tourNeeded(), false);
showTour();
click("data-next");
click("data-back");
assert.match(dialog.innerHTML, /Добро пожаловать/);
click("data-skip");
assert.equal(mounted, false);

import assert from "node:assert/strict";
import { shouldFinishOnIdle, stopMediaRecorder } from "../src/app/speech.ts";

assert.equal(shouldFinishOnIdle(false, 9000), true);
assert.equal(shouldFinishOnIdle(false, 8999), false);
assert.equal(shouldFinishOnIdle(true, 60_000), false);

let stopped = 0;
stopMediaRecorder({ state: "recording", stop() { stopped += 1; } });
assert.equal(stopped, 1);
stopMediaRecorder({ state: "inactive", stop() { throw new Error("нельзя"); } });
stopMediaRecorder({
  state: "recording",
  stop() { throw new DOMException("ended", "InvalidStateError"); },
});

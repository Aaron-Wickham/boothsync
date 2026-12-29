// node --test test/  (npm test): where the window was left (src/windowplace.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { windowPlace } = require("../src/windowplace.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("the place is kept a moment after the window stops moving, and not while it is in full screen", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-place-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const place = windowPlace(path.join(dir, "window.json"), { waitMs: 20 });
  assert.equal(place.saved(), null);
  let full = false;
  let x = 1;
  const w = Object.assign(new EventEmitter(), { isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => full, getNormalBounds: () => ({ x }) });
  const save = place.follow(w);
  w.emit("move");
  x = 2;
  w.emit("resize");
  assert.equal(place.saved(), null, "not yet");
  await wait(80);
  assert.deepEqual(place.saved(), { x: 2 });
  full = true;
  x = 3;
  save();
  await wait(40);
  assert.deepEqual(place.saved(), { x: 2 });
  full = false;
  save();
  await wait(40);
  assert.deepEqual(place.saved(), { x: 3 });
});

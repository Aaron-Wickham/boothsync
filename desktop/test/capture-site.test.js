// What the website's pictures need from scripts/capture-site.js (the script itself runs only under Electron).
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "capture-site.js"), "utf8");
const all = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "src", "lib", "steps.ts"), "utf8");
// a set's own steps: an event's Sets step is listed after them
const steps = [...all.slice(0, all.indexOf("EVENT_STEPS")).matchAll(/id: "(\w+)", label: "\w+", path:/g)].map((m) => m[1]);

test("the graphics chip stays on: without it log footage has no color and the scopes are empty", () => {
  assert.ok(!/^\s*app\.disableHardwareAcceleration/m.test(script));
});

test("every step has its picture, and its tour is marked as seen", () => {
  assert.equal(steps.length, 8);
  const tours = JSON.parse(/const TOURS = (\[.*?\]);/.exec(script)[1]);
  for (const step of steps) {
    assert.ok(tours.includes(step), `${step}'s tour would cover the picture`);
    assert.ok(script.includes(`path: \`/p/\${pid}/${step}\``), `${step} has no picture`);
  }
});

// node --test test/  (npm test): what is asked when the engine ended, or stopped answering (src/enginedown.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { askStopped, frozenQuestion } = require("../src/enginedown.js");

test("an engine that ended: Restart or Quit, and Show Logs asks again", () => {
  const run = (...answers) => {
    let logs = 0;
    return [askStopped((q) => q.buttons.indexOf(answers.shift()), () => logs++), logs];
  };
  assert.deepEqual(run("Restart"), ["restart", 0]);
  assert.deepEqual(run("Show Logs", "Show Logs", "Quit"), ["quit", 2]);
});

test("a frozen one: Wait or Restart; BoothSync.command's can only be waited for", async () => {
  let asked;
  const f = frozenQuestion({ ask: async (q) => ((asked = q), 1) });
  assert.equal(await f.restart(false), true);
  assert.deepEqual(asked.buttons, ["Wait", "Restart"]);
  const wait = frozenQuestion({ ask: async (q) => ((asked = q), 0) });
  assert.equal(await wait.restart(true), false);
  assert.deepEqual(asked.buttons, ["Wait"]);
  assert.match(asked.detail, /BoothSync\.command/);
});

test("it answers again: the question is put away, and nothing is restarted", async () => {
  const f = frozenQuestion({ ask: ({ signal }) => new Promise((r) => signal.addEventListener("abort", () => r(1))) });
  f.putAway(); // none open: nothing
  const answer = f.restart(false);
  f.putAway();
  assert.equal(await answer, false);
});

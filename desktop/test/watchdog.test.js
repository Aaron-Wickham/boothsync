// node --test test/  (npm test): an engine that stops answering is noticed, once, and taken back (src/watchdog.js);
// an update of this Mac's copy under way is seen (src/updating.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { watchEngine } = require("../src/watchdog.js");
const { markOf, updating } = require("../src/updating.js");

/** Runs the watch over a list of answers; returns what was said after each one. */
async function run(answers) {
  const said = [];
  let i = 0;
  await new Promise((done) => {
    const w = watchEngine({
      everyMs: 1,
      misses: 3,
      answers: async () => {
        if (i >= answers.length) {
          w.stop();
          done();
          return true;
        }
        const a = answers[i++];
        if (a === "throws") throw new Error("no answer");
        return a;
      },
      onFrozen: () => said.push(`frozen@${i}`),
      onBack: () => said.push(`back@${i}`),
    });
    // the watch never keeps the app alive by itself; the test does
    const hold = setInterval(() => {}, 5);
    void new Promise((r) => setTimeout(r, 2000)).then(() => clearInterval(hold));
    const was = done;
    done = () => {
      clearInterval(hold);
      was();
    };
  });
  return said;
}

test("said once after several misses in a row, and taken back when it answers", async () => {
  assert.deepEqual(await run([true, false, false, true, false, "throws", false, false, false, true, true]), ["frozen@7", "back@10"]);
  assert.deepEqual(await run([false, false, true, false, false, true]), [], "a slow moment is nothing");
});

test("an update under way is seen; none, or one that was cut off, isn't", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-updating-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  assert.equal(updating(repo), false);
  fs.mkdirSync(path.dirname(markOf(repo)), { recursive: true });
  for (const [text, expected] of [[String(process.pid), true], ["99999999", false], ["", false], ["x", false]]) {
    fs.writeFileSync(markOf(repo), text);
    assert.equal(updating(repo), expected, text);
  }
});

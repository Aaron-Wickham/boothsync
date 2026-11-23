// node --test test/  (npm test): the website capture waits for the demo set's analysis before editing it,
// and a 409 met anyway (the analysis went read-only: a re-run) is waited out and tried again
// (scripts/capture-wait.js, used by scripts/capture-site.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { analysisReady, waitForAnalysis, retryOn409, is409 } = require("../scripts/capture-wait.js");

/** A clock that moves only when waited on, and the answers the engine gives in turn (the last repeats). */
function fake(answers) {
  let t = 0;
  let i = 0;
  const lines = [];
  return {
    lines,
    opts: { pollMs: 5000, reportMs: 30_000, timeoutMs: 60_000, log: (l) => lines.push(l), wait: async (ms) => { t += ms; }, now: () => t },
    get: async () => {
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a;
    },
    calls: () => i,
  };
}

test("ready means a current, finished analysis", () => {
  assert.equal(analysisReady({ status: "ready", current: true }), true);
  assert.equal(analysisReady({ status: "ready" }), true);
  assert.equal(analysisReady({ status: "running", current: true }), false, "a re-run in progress");
  assert.equal(analysisReady({ status: "stale", current: false }), false, "the analysis version changed: read-only");
  assert.equal(analysisReady(null), false);
});

test("the capture waits through a re-analysis, saying how it's going", async () => {
  const f = fake([
    new Error("engine still starting"),
    { status: "stale", current: false, stale_reason: "version" },
    { status: "running", progress: 0.42, message: "beats" },
    ...Array(8).fill({ status: "running", progress: 0.8 }),
    { status: "ready", current: true, drops: [] },
  ]);
  const view = await waitForAnalysis(f.get, f.opts);
  assert.equal(view.status, "ready");
  assert.equal(f.calls(), 12);
  assert.match(f.lines[0], /waiting for the demo set's analysis: no answer, 0 s so far/);
  assert.ok(f.lines.some((l) => /running 80%, 30 s so far/.test(l)), f.lines.join("\n"));
  assert.match(f.lines.at(-1), /analysis ready after 55 s/);
});

test("an analysis that's ready at once is used without a word", async () => {
  const f = fake([{ status: "ready", current: true }]);
  await waitForAnalysis(f.get, f.opts);
  assert.deepEqual(f.lines, []);
});

test("the wait gives up after its time, and at once on a failed analysis", async () => {
  const slow = fake([{ status: "running", progress: 0.1 }]);
  await assert.rejects(waitForAnalysis(slow.get, slow.opts), /wasn't ready after 60 s \(running\)/);
  const broken = fake([{ status: "failed", code: "model_unavailable" }]);
  await assert.rejects(waitForAnalysis(broken.get, broken.opts), /analysis failed: model_unavailable/);
  assert.equal(broken.calls(), 1);
});

test("a 409 is waited out and tried again; anything else, or 409 after the last try, stops the capture", async () => {
  const err409 = new Error("409 http://127.0.0.1:8798/api/projects/7d5d5ad45f62/analysis/overrides");
  assert.ok(is409(err409));
  assert.ok(is409(new Error("Error: 409 http://127.0.0.1/x")), "as Electron passes it on");
  assert.ok(!is409(new Error("404 http://127.0.0.1/x")));
  assert.ok(!is409(new Error("took 409 ms")));
  let n = 0;
  let waits = 0;
  const quiet = { log: () => {} };
  const out = await retryOn409(async () => { if (++n < 3) throw err409; return "prepared"; }, async () => { waits++; }, quiet);
  assert.deepEqual([out, n, waits], ["prepared", 3, 2]);
  n = 0;
  await assert.rejects(retryOn409(async () => { n++; throw err409; }, async () => {}, quiet), /409/);
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(retryOn409(async () => { n++; throw new Error("500 http://x"); }, async () => {}, quiet), /500/);
  assert.equal(n, 1);
});

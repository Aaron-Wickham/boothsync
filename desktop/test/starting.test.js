// node --test test/  (npm test): getting the engine up, and what is asked when it doesn't come (src/starting.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { starting } = require("../src/starting.js");

/** `answers`: the label of the button chosen for each question. */
function setUp({ answers = [], packs = {}, slowMs } = {}) {
  const did = { said: [], asked: [], logs: 0, left: 0, shown: 0, forgot: [], pruned: [], quitting: false };
  const s = starting({
    root: "/packs",
    fetchImpl: () => {},
    slowMs,
    splash: { show: () => did.shown++, say: (...a) => did.said.push(a) },
    ask: async (q) => {
      did.asked.push(q);
      const a = answers.shift();
      if (a === "(app quits)") did.quitting = true;
      return a === "(app quits)" ? q.cancelId : q.buttons.indexOf(a);
    },
    showLogs: () => did.logs++,
    quitting: () => did.quitting,
    leave: () => did.left++,
    packs: { ensureRuntime: async () => "/packs/k", pruneOld: (...a) => did.pruned.push(a), forget: (...a) => did.forgot.push(a), ...packs },
  });
  return Object.assign(did, s);
}
/** An engine that fails `fails` times first. */
const engine = (fails, cfg = { mode: "bundled" }) => ({ cfg, tries: 0, async start() { if (this.tries++ < fails) throw new Error("no"); return 8765; } });

test("an engine that comes up is its port; one that is slow says so", async () => {
  assert.equal(await setUp().startEngine(engine(0)), 8765);
  const s = setUp({ slowMs: 5 });
  assert.equal(await s.startEngine({ cfg: {}, start: () => new Promise((r) => setTimeout(() => r(1), 40)) }), 1);
  assert.match(s.said[0][0], /Still starting/);
});

test("one that doesn't: Show Logs asks again, Try Again tries again, Quit leaves", async () => {
  const s = setUp({ answers: ["Show Logs", "Try Again", "Quit"] });
  const e = engine(2);
  assert.equal(await s.startEngine(e), null);
  assert.deepEqual([e.tries, s.logs, s.asked.length, s.left], [2, 1, 3, 1]);
});

test("quitting while it starts asks nothing", async () => {
  const s = setUp();
  assert.equal(await s.startEngine({ cfg: {}, start: async () => { throw Object.assign(new Error("quitting"), { stopped: true }); } }), null);
  s.quitting = true;
  assert.equal(await s.startEngine(engine(1)), null);
  assert.equal(await s.startEngine(engine(0)), null);
  assert.deepEqual(s.asked, []);
  const during = setUp({ answers: ["(app quits)"] });
  assert.equal(await during.startEngine(engine(1)), null);
  assert.equal(during.left, 0, "it is leaving already");
});

test("Download Its Engine Again drops the pack, gets it, and starts that one", async () => {
  const s = setUp({ answers: ["Download Its Engine Again"] });
  const e = engine(1, { mode: "runtime", runtime: { key: "k" }, runtimeDir: "/old" });
  assert.equal(await s.startEngine(e), 8765);
  assert.deepEqual(s.forgot, [["/packs", "k"]]);
  assert.equal(e.cfg.runtimeDir, "/packs/k");
  assert.equal(s.shown, 1);
});

test("a download that fails is asked about; Quit gives no folder", async () => {
  let n = 0;
  const failing = { ensureRuntime: async (_m, { onProgress }) => {
    onProgress({ phase: "download", received: 120e6, total: 335e6 });
    onProgress({ phase: "download", received: 121e6, total: 335e6 }); // too soon after to be shown
    if (n++ < 1) throw { code: "network" };
    return "/packs/k";
  } };
  const s = setUp({ answers: ["Try Again"], packs: failing });
  assert.equal(await s.runtimeReady({ key: "k", size: 335e6 }), "/packs/k");
  assert.deepEqual(s.pruned, [["/packs", "k"]]);
  assert.deepEqual(s.said[0], ["Downloading BoothSync's engine: 120 of 335 MB", 120 / 335, true]);
  assert.match(s.said[1][0], /couldn't get its engine/);
  n = 0;
  assert.equal(await setUp({ answers: ["Quit"], packs: failing }).runtimeReady({ key: "k" }), null);
});

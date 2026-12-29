// node --test test/  (npm test): the way out (src/quitting.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { quitter } = require("../src/quitting.js");

const WORK = [{ kind: "sync", status: "running", project_name: "Night set" }];

function setUp({ engine = { ready: true, shared: false }, jobs = [], answer = 0, frozen = false } = {}) {
  const did = { stops: [], asked: [], hidden: 0, quits: 0, looked: 0, answer };
  if (engine) engine.stop = async (ms) => void did.stops.push(ms);
  did.q = quitter({
    engine: () => engine,
    frozen: () => frozen,
    jobs: async () => (did.looked++, jobs),
    ask: async (question) => (did.asked.push(question), did.answer),
    asking: () => {},
    hide: () => did.hidden++,
    quit: () => did.quits++,
  });
  return did;
}

test("nothing running: the engine is stopped, then the app goes", async () => {
  const d = setUp();
  await d.q.request();
  assert.deepEqual([d.asked.length, d.stops, d.hidden, d.quits, d.q.going()], [0, [5000], 1, 1, true]);
});

test("work running is asked about; Keep working keeps all of it, and it is asked again next time", async () => {
  const d = setUp({ jobs: WORK });
  await d.q.request();
  assert.deepEqual([d.asked.length, d.stops.length, d.hidden, d.quits, d.q.going(), d.q.mayClose()], [1, 0, 0, 0, false, false]);
  d.answer = 1;
  await d.q.request();
  assert.deepEqual([d.asked.length, d.stops.length, d.quits], [2, 1, 1]);
});

test("asked twice at once, there is one question", async () => {
  const d = setUp({ jobs: WORK });
  await Promise.all([d.q.request(), d.q.request()]);
  assert.equal(d.asked.length, 1);
});

test("a frozen engine isn't waited for: asked about at once, and given a second to stop", async () => {
  const d = setUp({ frozen: true, answer: 1 });
  await d.q.request();
  assert.equal(d.looked, 0);
  assert.match(d.asked[0].message, /may still be working/);
  assert.deepEqual(d.stops, [1000]);
});

test("an engine that isn't ours is neither asked about nor stopped; before there is one, neither", async () => {
  for (const engine of [{ ready: true, shared: true }, null]) {
    const d = setUp({ engine, jobs: WORK });
    await d.q.request();
    assert.deepEqual([d.looked, d.asked.length, d.stops.length, d.quits], [0, 0, 0, 1]);
  }
});

test("Electron's quit is held back until the engine is down", async () => {
  const d = setUp();
  d.q.engineUp(false);
  let held = 0;
  const e = { preventDefault: () => held++ };
  d.q.beforeQuit(e);
  assert.equal(held, 1);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(d.quits, 1);
  d.q.beforeQuit(e);
  assert.equal(held, 1, "now it goes");
  const shared = setUp({ engine: { ready: true, shared: true } });
  shared.q.engineUp(true);
  shared.q.beforeQuit(e);
  assert.deepEqual([held, shared.q.mayClose(), shared.q.going()], [1, true, true]);
});

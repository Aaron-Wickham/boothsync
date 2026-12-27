const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { watchWindow, stoppedUrl } = require("../src/crash");

const ORIGIN = "http://127.0.0.1:8765";
const tick = () => new Promise((r) => setImmediate(r));

function setup({ at = "/p/a/drops", answer = 0, busy = false, wait = null } = {}) {
  const w = new EventEmitter();
  const seen = { loaded: [], asked: [], left: 0, killed: 0 };
  w.webContents = new EventEmitter();
  w.webContents.getURL = () => ORIGIN + at;
  w.webContents.forcefullyCrashRenderer = () => {
    seen.killed++;
    w.webContents.emit("render-process-gone", {}, { reason: "killed", exitCode: 9 });
  };
  w.isDestroyed = () => false;
  w.isVisible = () => true;
  w.loadURL = (u) => seen.loaded.push(u);
  const dialog = {
    showMessageBox: async (...a) => {
      seen.asked.push(a.at(-1));
      if (wait) await wait;
      return { response: answer };
    },
  };
  watchWindow(w, { dialog, origin: () => ORIGIN, busy: () => busy, leave: { label: "Quit", run: () => seen.left++ } });
  return { w, seen, gone: (reason = "crashed") => w.webContents.emit("render-process-gone", {}, { reason, exitCode: 5 }) };
}

test("a page that died gives way to the app's own screen, which knows where it was", () => {
  const { seen, gone } = setup({ at: "/p/a/clips?x=1&y=2" });
  gone();
  const u = new URL(seen.loaded[0]);
  assert.equal(u.pathname, "/stopped");
  assert.equal(u.searchParams.get("from"), "/p/a/clips?x=1&y=2");
  assert.match(u.searchParams.get("why"), /crashed, 5/);
  assert.equal(seen.asked.length, 0);
});

test("when that screen dies too, a dialog asks instead of loading it for ever", async () => {
  const { seen, gone } = setup({ at: stoppedUrl("", "/p/a/drops", "x") });
  gone();
  await tick();
  assert.equal(seen.asked[0].message, "BoothSync stopped working");
  assert.deepEqual(seen.loaded, [`${ORIGIN}/`]);
});

test("nothing is said while quitting, or for a page that ended as it should", () => {
  const a = setup({ busy: true });
  a.gone();
  a.w.webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", `${ORIGIN}/`, true);
  const b = setup();
  b.gone("clean-exit");
  assert.deepEqual([a.seen.loaded, a.seen.asked, b.seen.loaded], [[], [], []]);
});

test("a page that didn't load can be loaded again, or left", async () => {
  const fail = (s, code = -102, main = true) => s.w.webContents.emit("did-fail-load", {}, code, "ERR_CONNECTION_REFUSED", `${ORIGIN}/p/a/cuts`, main);
  const again = setup();
  fail(again);
  fail(again); // one question at a time
  await tick();
  assert.equal(again.seen.asked.length, 1);
  assert.deepEqual(again.seen.loaded, [`${ORIGIN}/p/a/cuts`]);
  const leave = setup({ answer: 1 });
  fail(leave);
  await tick();
  assert.equal(leave.seen.left, 1);
  const quiet = setup();
  fail(quiet, -3);
  fail(quiet, -102, false);
  assert.equal(quiet.seen.asked.length, 0);
});

test("a frozen page can be waited for or reloaded where it was", async () => {
  const wait = setup();
  wait.w.emit("unresponsive");
  await tick();
  assert.deepEqual([wait.seen.killed, wait.seen.loaded], [0, []]);
  const reload = setup({ answer: 1 });
  reload.w.emit("unresponsive");
  await tick();
  assert.equal(reload.seen.killed, 1);
  assert.deepEqual(reload.seen.loaded, [`${ORIGIN}/p/a/drops`]);
});

test("the question goes away when the page answers again", async () => {
  let release;
  const s = setup({ answer: 1, wait: new Promise((r) => (release = r)) });
  s.w.emit("unresponsive");
  s.w.emit("responsive");
  assert.equal(s.seen.asked[0].signal.aborted, true);
  release();
  await tick();
  assert.equal(s.seen.killed, 0);
});

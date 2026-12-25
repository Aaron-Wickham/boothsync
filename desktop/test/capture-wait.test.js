// node --test test/  (npm test): the website capture waits for the demo set's analysis before editing it,
// and a 409 met anyway (the analysis went read-only: a re-run) is waited out and tried again
// (scripts/capture-wait.js, used by scripts/capture-site.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { analysisReady, waitForAnalysis, retryOn409, is409, offlineIn, waitForJobs } = require("../scripts/capture-wait.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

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

test("a demo set with anything offline is named, so no images are taken of it", () => {
  assert.deepEqual(offlineIn({ master_offline: false, cameras: [{ name: "A", recordings: [{ offline: false }] }] }), []);
  assert.deepEqual(offlineIn({ master_offline: true, cameras: [{ label: "GOPRO 1", recordings: [{ offline: true }, { offline: true }] }], room_sounds: [{ label: "H5", recordings: [{ offline: true }] }] }),
    ["the music", "GOPRO 1 (2 recordings)", "H5 (1 recording)"]);
  assert.deepEqual(offlineIn(null), []);
});

test("the demo copy has its own title and music name, and every path in it moves together (scripts/make-demo.py)", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "demo-"));
  const src = path.join(tmp, "#099 (Someone)");
  const root = path.join(tmp, "release");
  fs.mkdirSync(path.join(src, "proxies"), { recursive: true });
  fs.mkdirSync(path.join(src, "analysis"));
  fs.mkdirSync(path.join(src, "exports"));
  fs.mkdirSync(root);
  const master = path.join(tmp, "Label Name #099 Master.WAV");
  fs.writeFileSync(master, "x");
  fs.writeFileSync(path.join(src, "proxies", "a.mp4"), "x");
  const made = new Date("2026-01-02T03:04:05.678Z");
  fs.utimesSync(path.join(src, "proxies", "a.mp4"), made, made);
  fs.writeFileSync(path.join(src, "exports", "big.mp4"), "x");
  fs.writeFileSync(path.join(src, "project.json"), JSON.stringify({ id: "abc123", name: "#099 (Someone)", master_audio: { path: master },
    cameras: [{ name: "GOPRO 1", recordings: [{ path: "/elsewhere/GX01.MP4", proxy_path: path.join(src, "proxies", "a.mp4") }] }] }));
  fs.writeFileSync(path.join(src, "analysis", "analysis.json"), JSON.stringify({ stamp: { master_path: master } }));
  const before = fs.readFileSync(path.join(src, "project.json"), "utf8");
  execFileSync("python3", [path.join(__dirname, "..", "scripts", "make-demo.py"), src, root, "Friday Night Set"]);
  const dst = path.join(root, "demo", "projects", "set");
  const real = (p) => fs.realpathSync(p);
  const p = JSON.parse(fs.readFileSync(path.join(dst, "project.json"), "utf8"));
  assert.equal(p.name, "Friday Night Set");
  assert.equal(path.basename(p.master_audio.path), "Mixer recording.wav");
  assert.equal(real(p.master_audio.path), real(master));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dst, "analysis", "analysis.json"), "utf8")).stamp.master_path, p.master_audio.path);
  const proxy = p.cameras[0].recordings[0].proxy_path;
  assert.equal(real(path.dirname(proxy)), path.join(real(dst), "proxies"), "previews of its own, not a link to the project's");
  assert.equal(fs.statSync(proxy).mtimeMs, made.getTime(), "with their times: what was found in them still holds");
  fs.writeFileSync(proxy, "remade");
  assert.equal(fs.readFileSync(path.join(src, "proxies", "a.mp4"), "utf8"), "x", "a preview remade in the copy never reaches the project");
  assert.ok(p.cameras[0].recordings[0].proxy_path.includes(path.join("demo", "projects", "set", "proxies")));
  assert.ok(!fs.existsSync(path.join(dst, "exports")));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "demo.json"), "utf8")), { project: "abc123", name: "Friday Night Set" });
  const reg = JSON.parse(fs.readFileSync(path.join(root, "demo", "projects.json"), "utf8"));
  assert.equal(reg.abc123.name, "Friday Night Set");
  assert.ok(!JSON.stringify([p, reg]).includes("#099") || p.cameras[0].recordings[0].path, "the title is nowhere in the copy's names");
  assert.equal(fs.readFileSync(path.join(src, "project.json"), "utf8"), before, "the project it was made from is only read");
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the capture waits until no job is queued or running, and stays quiet a moment", async () => {
  let t = 0;
  const answers = [[{ status: "running" }, { status: "done" }], [{ status: "queued" }], [], [{ status: "running" }], [], [], []];
  let asked = 0;
  const logs = [];
  await waitForJobs(async () => answers[Math.min(asked++, answers.length - 1)], { pollMs: 3000, quietMs: 4000, wait: async (ms) => { t += ms; }, now: () => t, log: (m) => logs.push(m) });
  assert.equal(asked, 7, "a job that starts after a quiet moment restarts the wait");
  assert.equal(logs.length, 1);
  t = 0;
  await assert.rejects(waitForJobs(async () => [{ status: "running" }], { timeoutMs: 10_000, wait: async (ms) => { t += ms; }, now: () => t, log: () => {} }), /wasn't done after 10 s/);
});

// node --test test/  (npm test): the frozen engine's smoke test (scripts/smoke-engine.sh), run against a
// stand-in engine: a small server that answers /api/health the way each case needs. Nothing is built.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SMOKE = path.join(__dirname, "..", "scripts", "smoke-engine.sh");

const SERVER = `
const http = require("node:http");
const mode = process.env.FAKE_ENGINE;
if (process.argv.includes("--self-test")) {
  const models = process.argv.includes("--models") ? process.argv[process.argv.indexOf("--models") + 1] : "";
  if (models) console.log("models from " + models);
  if (mode === "selftest") { console.log("import torch: ok"); console.log("self-test FAILED: ModuleNotFoundError: No module named 'demucs'"); process.exit(1); }
  if (mode === "selftest-quiet") process.exit(0); // exits 0 without saying OK: still a failure
  console.log("import torch: ok"); console.log("OK"); process.exit(0);
}
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
if (mode === "dies") { console.error("ImportError: no module named torch._inductor"); process.exit(3); }
if (mode === "torch") console.error("WARNING boothsync.analysis.models: torch unavailable, analysis on the CPU");
const health = {
  ok: true, ffmpeg: mode === "no-ffmpeg" ? "ffmpeg not found" : "ffmpeg version 9.0.2", ffprobe: "ffprobe version 9.0.2",
  home: process.env.BOOTHSYNC_HOME,
  analysis: mode === "missing" ? { ready: false, device: "cpu", detail: "missing libraries: demucs" } : { ready: true, device: mode === "torch" ? "cpu" : "mps", detail: "" },
};
http.createServer((req, res) => {
  if (req.url !== "/api/health") { res.statusCode = 404; return res.end(); }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(health));
}).listen(port, "127.0.0.1");
`;

/** A stand-in for build/engine/boothsync-engine, and the smoke test's result on it. */
function smoke(mode, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-fake-engine-"));
  fs.writeFileSync(path.join(dir, "server.js"), SERVER);
  const engine = path.join(dir, "boothsync-engine");
  // the smoke test gives the engine the app's PATH (its own ffmpeg, then the system's): node by its full path
  fs.writeFileSync(engine, `#!/bin/bash\nexec "${process.execPath}" "${path.join(dir, "server.js")}" "$@"\n`, { mode: 0o755 });
  const r = spawnSync("/bin/bash", [SMOKE, engine], { encoding: "utf8", env: { ...process.env, FAKE_ENGINE: mode, BOOTHSYNC_SMOKE_WAIT: "20", BOOTHSYNC_SMOKE_COLOR: "/usr/bin/true", BOOTHSYNC_SMOKE_FFMPEG: "/usr/bin/true", BOOTHSYNC_SMOKE_MODELS: path.join(dir, "no-models"), ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("an engine that starts and answers passes", () => {
  const r = smoke("ok");
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /smoke test passed: ffmpeg version 9\.0\.2; analysis on mps/);
});

test("the engine's self-test runs first: a failure, or no OK, stops it before it is started", () => {
  const r = smoke("selftest");
  assert.equal(r.code, 1);
  assert.match(r.err, /the engine's self-test/);
  assert.match(r.err, /No module named 'demucs'/);
  assert.equal(smoke("selftest-quiet").code, 1);
});

test("the self-test is given the weights folder when there is one", () => {
  const models = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-fake-models-"));
  const r = smoke("ok", { BOOTHSYNC_SMOKE_MODELS: models });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /self-test passed \(weights in /);
});

test("an engine that stops before answering fails, and its output is shown", () => {
  const r = smoke("dies");
  assert.equal(r.code, 1);
  assert.match(r.err, /stopped before it answered/);
  assert.match(r.err, /no module named torch\._inductor/);
});

test("an engine whose PyTorch didn't import fails, though it answers", () => {
  const r = smoke("torch");
  assert.equal(r.code, 1);
  assert.match(r.err, /PyTorch didn't import/);
});

test("missing analysis libraries or a missing ffmpeg fail", () => {
  const missing = smoke("missing");
  assert.equal(missing.code, 1);
  assert.match(missing.err, /analysis not ready: missing libraries: demucs/);
  const ffmpeg = smoke("no-ffmpeg");
  assert.equal(ffmpeg.code, 1);
  assert.match(ffmpeg.err, /ffmpeg not found/);
});

test("no engine at all is an error, not a pass", () => {
  const r = spawnSync("/bin/bash", [SMOKE, path.join(os.tmpdir(), "no-such-boothsync-engine")], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no engine at/);
});

test("a color program that doesn't run stops the build", () => {
  const r = smoke("ok", { BOOTHSYNC_SMOKE_COLOR: "/usr/bin/false" });
  assert.equal(r.code, 1);
  assert.match(r.err, /the color program/);
});

test("a shipped ffmpeg that can't save a video stops the build", () => {
  const r = smoke("ok", { BOOTHSYNC_SMOKE_FFMPEG: "/usr/bin/false" });
  assert.equal(r.code, 1);
  assert.match(r.err, /ffmpeg that ships can't save h264_videotoolbox/);
});

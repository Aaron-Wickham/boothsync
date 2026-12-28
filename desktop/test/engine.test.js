// node --test test/  (npm test): which engine the app uses, against real local servers (electron stubbed out;
// nothing is started: every case here ends before the engine would be run, or fails on a missing command)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const os = require("node:os");
const Module = require("node:module");
const { spawn } = require("node:child_process");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { getPath: () => os.tmpdir(), isPackaged: false } };
  return load.call(this, request, ...rest);
};
const { Engine, probe, healthy, waitHealthy } = require("../src/engine.js");
const { engineCommand } = require("../src/config.js");

/** A stand-in engine: /api/health open, everything else needs `key` (null: no key, like BoothSync.command's). */
function fakeEngine(t, key) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const ok = req.url === "/api/health" || key === null || req.headers["x-boothsync-token"] === key;
      res.writeHead(ok ? 200 : 403, { "content-type": "application/json" });
      res.end(ok ? (req.url === "/api/health" ? '{"ok":true,"ffmpeg":"ffmpeg version 9"}' : "{}") : '{"error":"forbidden_token"}');
    });
    t.after(() => srv.close());
    srv.listen(0, "127.0.0.1", () => resolve(srv.address().port));
  });
}

test("an engine started with another launch's key is healthy but refuses this launch", async (t) => {
  const port = await fakeEngine(t, "last-launch");
  assert.equal(await healthy(port), true);
  assert.equal(await probe(port, "this-launch"), 403);
  assert.equal(await probe(port, "last-launch"), 200);
});

test("an engine with no key (BoothSync.command) takes any launch", async (t) => {
  const port = await fakeEngine(t, null);
  assert.equal(await probe(port, "this-launch"), 200);
});

test("no engine: no answer, and an engine that goes quiet is given up on", async (t) => {
  const srv = http.createServer(() => {}); // accepts, never answers
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
  assert.equal(await probe(port, "k", 150), null);
  assert.equal(await healthy(port, 150), false);
  srv.closeAllConnections();
  await new Promise((r) => srv.close(r));
  assert.equal(await probe(port, "k", 150), null); // nothing listening
});

test("this Mac's copy runs the engine through the entry point that leaves with the app", () => {
  const repo = require("node:path").resolve(__dirname, "..", "..");
  const { cmd, args, env } = engineCommand({ mode: "repo", repo, token: "k" }, 9123);
  assert.match(cmd, /engine\/\.venv\/bin\/python$/);
  assert.match(args[0], /engine\/packaging\/boothsync_engine\.py$/);
  assert.deepEqual(args.slice(1), ["--source", "--host", "127.0.0.1", "--port", "9123"]);
  assert.ok(env.PYTHONPATH.split(":")[0].endsWith("engine/src"));
  assert.equal(env.BOOTHSYNC_TOKEN, "k");
  assert.equal(env.BOOTHSYNC_PORT, "9123");
});

test("the small installer runs the engine, ffmpeg and models from its runtime pack, the screens from the app", () => {
  const was = process.resourcesPath;
  process.resourcesPath = "/Applications/BoothSync.app/Contents/Resources";
  try {
    const dir = "/Users/x/Library/Application Support/BoothSync/runtime/0123456789abcdef";
    const c = engineCommand({ mode: "runtime", runtimeDir: dir, token: "k" }, 9000);
    assert.equal(c.cmd, `${dir}/engine/boothsync-engine`);
    assert.equal(c.env.BOOTHSYNC_BUNDLED_MODELS, `${dir}/models`);
    assert.equal(c.env.PATH.split(":")[0], `${dir}/bin`);
    assert.equal(c.env.BOOTHSYNC_UI_DIST, "/Applications/BoothSync.app/Contents/Resources/ui");
    assert.equal(c.env.BOOTHSYNC_TOKEN, "k");
    // its own code is the app's, and what Python makes of it goes beside the pack: never into the signed app
    assert.equal(c.env.BOOTHSYNC_CODE, "/Applications/BoothSync.app/Contents/Resources/code");
    assert.equal(c.env.BOOTHSYNC_CODE_CACHE, `${dir}/code-cache`);
    assert.throws(() => engineCommand({ mode: "runtime" }, 9000), /hasn't been downloaded/);
    // the full installer is as it was
    assert.equal(engineCommand({ mode: "bundled" }, 9000).cmd, "/Applications/BoothSync.app/Contents/Resources/engine/boothsync-engine");
  } finally {
    process.resourcesPath = was;
  }
});

test("another program on the usual port is not taken for the engine", async (t) => {
  for (const body of ["<!doctype html><title>My site</title>", "{}", "null"]) {
    const srv = http.createServer((_req, res) => res.end(body)); // answers 200 to everything
    t.after(() => srv.close());
    const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
    assert.equal(await healthy(port), false, body);
  }
});

test("an engine ended by a signal while it starts is noticed at once", async () => {
  const child = spawn("/bin/sh", ["-c", "kill -SEGV $$"]);
  await new Promise((r) => child.once("exit", r));
  const at = Date.now();
  assert.equal(await waitHealthy(1, 5000, child), false);
  assert.ok(Date.now() - at < 1000);
});

test("quitting asks the engine to stop and leaves what it started to it", async () => {
  // an engine that starts another program and says, when asked to stop, whether that one still runs
  const child = spawn(process.execPath, ["-e", `
    const kid = require("node:child_process").spawn("/bin/sleep", ["30"]);
    process.on("SIGTERM", () => setTimeout(() => process.exit(kid.exitCode === null && kid.signalCode === null ? 0 : 9), 200));
    console.log("up");`], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((r) => child.stdout.once("data", r));
  const e = new Engine({}, null);
  e.child = child;
  await e.stop();
  assert.equal(child.exitCode, 0);
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* none left */ }
});

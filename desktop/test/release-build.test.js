// node --test test/  (npm test): what stops a bad build (scripts/ffmpeg.sh, scripts/smoke-app.sh and the order they
// run in), against stand-ins: nothing is built and no real app is opened
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPTS = path.join(__dirname, "..", "scripts");
const tmp = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-build-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const script = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
};

test("ffmpeg is built again when the way it is built changed, not only its version", (t) => {
  const dir = tmp(t);
  const bin = path.join(dir, "build", "bin");
  const build = path.join(dir, "scripts", "build-ffmpeg.sh");
  // as the real one: binaries that are there are kept
  const recipe = (flags) => script(build, `B="$(dirname "$0")/../build/bin"; mkdir -p "$B"; [[ -x "$B/ffmpeg" ]] && exit 0; echo "${flags}" >"$B/ffmpeg"; cp "$B/ffmpeg" "$B/ffprobe"; chmod +x "$B"/ff*; echo built`);
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.copyFileSync(path.join(SCRIPTS, "ffmpeg.sh"), path.join(dir, "scripts", "ffmpeg.sh"));
  const run = () => {
    const r = spawnSync("/bin/bash", [path.join(dir, "scripts", "ffmpeg.sh")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  recipe("--one");
  fs.mkdirSync(bin, { recursive: true });
  script(path.join(bin, "ffmpeg"), "made before this was kept track of");
  assert.equal(run(), "built", "no record of how it was made: made again");
  assert.equal(run(), "");
  recipe("--two");
  assert.equal(run(), "built");
  assert.equal(fs.readFileSync(path.join(bin, "ffmpeg"), "utf8"), "--two\n");
});

test("both installers open the packed app before it can be published", () => {
  const { scripts } = require("../package.json");
  for (const name of ["dist", "dist:runtime"]) {
    const steps = scripts[name].split(" && ").map((s) => s.split(" ")[0]);
    assert.ok(steps.indexOf("./scripts/smoke-app.sh") > steps.indexOf("electron-builder"), name);
    assert.ok(steps.indexOf("./scripts/smoke-app.sh") < steps.indexOf("rm"), `${name}: before the app is removed`);
    assert.ok(steps.includes("./scripts/ffmpeg.sh"), name);
  }
});

/** The app smoke test on a stand-in app whose program runs `body` ($DATA: where the app keeps its things). */
function smokeApp(t, body, engine = { mode: "bundled" }, wait = "4") {
  const dir = tmp(t);
  const app = path.join(dir, "BoothSync.app");
  script(path.join(app, "Contents", "MacOS", "BoothSync"), `DATA="$BOOTHSYNC_HOME/desktop"; echo "$BOOTHSYNC_HOME $BOOTHSYNC_PORT" >"${dir}/ran"\n${body}`);
  fs.mkdirSync(path.join(app, "Contents", "Resources"));
  fs.writeFileSync(path.join(app, "Contents", "Resources", "engine.json"), JSON.stringify(engine));
  for (const part of ["engine", "models", "bin"]) script(path.join(dir, "parts", part, part === "engine" ? "boothsync-engine" : "x"), "");
  const r = spawnSync("/bin/bash", [path.join(SCRIPTS, "smoke-app.sh"), app], { encoding: "utf8", env: { ...process.env, BOOTHSYNC_SMOKE_WAIT: wait, BOOTHSYNC_SMOKE_PARTS: path.join(dir, "parts") } });
  const [home, port] = fs.readFileSync(path.join(dir, "ran"), "utf8").trim().split(" ");
  assert.notEqual(port, "8765");
  assert.ok(!fs.existsSync(home), "its scratch settings are gone");
  return r;
}

test("an app that draws its first screen passes, and is closed again", (t) => {
  const r = smokeApp(t, 'echo 1.0.9 >"$DATA/opened"; exec sleep 60');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /passed: BoothSync 1\.0\.9 opened/);
});

test("the small installer's app is given the engine that was just built", (t) => {
  const key = "0123456789abcdef";
  const body = `P="$DATA/runtime/${key}"; [[ -x "$P/engine/boothsync-engine" && -d "$P/bin" && -d "$P/models" && "$(cat "$P/.complete")" == "${"a".repeat(64)}" ]] && echo 1.0.9 >"$DATA/opened"; exec sleep 60`;
  const r = smokeApp(t, body, { mode: "runtime", runtime: { key, sha256: "a".repeat(64) } });
  assert.equal(r.status, 0, r.stderr);
});

test("an app that ends, or never draws a screen, stops the build and shows why", (t) => {
  const ends = smokeApp(t, "echo 'Cannot find module' >&2; exit 1");
  assert.equal(ends.status, 1);
  assert.match(ends.stderr, /ended before its first screen[\s\S]*Cannot find module/);
  const hangs = smokeApp(t, 'mkdir -p "$DATA/logs"; echo "no port" >"$DATA/logs/engine.log"; exec sleep 60', undefined, "2");
  assert.equal(hangs.status, 1);
  assert.match(hangs.stderr, /no first screen in 2 s[\s\S]*no port/);
});

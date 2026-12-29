// node --test test/  (npm test): one engine at a time on the same projects (src/homelock.js and its shell twin,
// scripts/engine-lock.sh), in scratch folders
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const lock = require("../src/homelock.js");

const SHELL = path.join(__dirname, "..", "..", "scripts", "engine-lock.sh");
const scratch = (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-lock-"));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const yes = () => true;
const sh = (home, body) => spawnSync("/bin/bash", ["-c", `source "${SHELL}"; L="${lock.lockFile(home)}"; ${body}`], { encoding: "utf8" });

test("the folder is the engine's own", () => {
  assert.equal(lock.homeDir({}), path.join(os.homedir(), ".boothsync"));
  assert.equal(lock.homeDir({ BOOTHSYNC_HOME: "/x/y" }), "/x/y");
  assert.equal(lock.homeDir({ BOOTHSYNC_HOME: "~/z" }), path.join(os.homedir(), "z"));
});

test("the first to start has it; the second is told who; given back, it is free", (t) => {
  const home = path.join(scratch(t), "new"); // the first launch: no folder yet
  assert.equal(lock.claim(home, { pid: 11, isRunning: yes }), null);
  assert.equal(lock.claim(home, { pid: 11, isRunning: yes }), null, "its own again: a restarted engine");
  assert.deepEqual(lock.claim(home, { pid: 22, isRunning: yes }), { pid: 11, port: 0, kind: "app" });
  lock.release(home, 22); // not its own
  assert.ok(lock.holder(home, yes));
  lock.release(home, 11);
  assert.equal(lock.claim(home, { pid: 22, isRunning: yes }), null);
});

test("a lock left by a crash, or that makes no sense, counts as none", (t) => {
  const home = scratch(t);
  for (const text of ["11 0 app\n", "", "garbage"]) {
    fs.writeFileSync(lock.lockFile(home), text);
    assert.equal(lock.claim(home, { pid: 22, isRunning: () => false }), null, text);
    assert.equal(fs.readFileSync(lock.lockFile(home), "utf8"), "22 0 app\n");
  }
  // a number now used by some other program: not BoothSync's
  fs.writeFileSync(lock.lockFile(home), "1 0 app\n");
  assert.equal(lock.holder(home), null);
});

test("BoothSync.command and the app see each other's lock", (t) => {
  const home = scratch(t);
  // the shell's own lock, read by the app while that shell runs ("start.sh" is in its command line)
  const r = sh(home, `engine_lock_take "$L" 8790; echo "took $?"; "${process.execPath}" -e 'console.log(JSON.stringify(require(process.argv[1]).holder(process.argv[2])))' "${path.join(__dirname, "..", "src", "homelock.js")}" "${home}"; engine_lock_release "$L"; [[ -e "$L" ]] || echo gone # start.sh`);
  const [took, seen, gone] = r.stdout.trim().split("\n");
  assert.equal(took, "took 0", r.stderr);
  assert.equal(JSON.parse(seen).kind, "command");
  assert.equal(JSON.parse(seen).port, 8790);
  assert.equal(gone, "gone");
  // the app's, read by the shell: this test runs as `node`, so ps is given an answer
  assert.equal(lock.claim(home), null);
  const has = sh(home, `ps() { echo /Applications/BoothSync.app/Contents/MacOS/BoothSync; }; engine_lock_holder "$L"; engine_lock_take "$L" 1; echo "took $?"`);
  assert.equal(has.stdout, `${process.pid} 0 app\ntook 1\n`);
  assert.match(sh(home, `ps() { return 1; }; engine_lock_take "$L" 1; echo "took $?"`).stdout, /took 0/, "the app is gone");
});

// One engine at a time on the same projects. The app and BoothSync.command (scripts/engine-lock.sh) each write
// who they are in `engine.lock` in BoothSync's folder before they start an engine: "<pid> <port> <app|command>".
// A lock whose program is gone (a crash, a power cut) counts as none. test/homelock.test.js.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/** BoothSync's folder, as the engine works it out (engine/src/boothsync/paths.py). */
function homeDir(env = process.env) {
  const set = env.BOOTHSYNC_HOME;
  if (!set) return path.join(os.homedir(), ".boothsync");
  return set === "~" || set.startsWith("~/") ? path.join(os.homedir(), set.slice(1)) : set;
}

const lockFile = (home) => path.join(home, "engine.lock");

/** Is `pid` one of BoothSync's own? After a restart of the Mac its number may be any other program's. */
function running(pid) {
  const r = spawnSync("/bin/ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  return r.status === 0 && /boothsync|start\.sh|electron/i.test(r.stdout);
}

/** Who has the lock: {pid, port, kind}, or null (none, unreadable, or its program is gone). */
function holder(home, isRunning = running) {
  let text;
  try {
    text = fs.readFileSync(lockFile(home), "utf8");
  } catch {
    return null;
  }
  const m = /^(\d+) (\d+) (app|command)\s*$/.exec(text);
  return m && isRunning(Number(m[1])) ? { pid: Number(m[1]), port: Number(m[2]), kind: m[3] } : null;
}

/** Take the lock for this app: null when it is ours, else who has it. A folder that can't be written has no lock. */
function claim(home, { pid = process.pid, isRunning = running } = {}) {
  const file = lockFile(home);
  for (let tries = 0; tries < 3; tries++) {
    const left = fs.existsSync(file);
    const has = holder(home, isRunning);
    if (has) return has.pid === pid ? null : has;
    try {
      fs.mkdirSync(home, { recursive: true });
      if (left) fs.rmSync(file, { force: true }); // its program is gone
      fs.writeFileSync(file, `${pid} 0 app\n`, { flag: "wx" }); // fails when another start got in between
      return null;
    } catch (err) {
      if (err.code !== "EEXIST") return null;
    }
  }
  return holder(home, isRunning);
}

/** Give the lock back, when it is ours. */
function release(home, pid = process.pid) {
  try {
    if (fs.readFileSync(lockFile(home), "utf8").startsWith(`${pid} `)) fs.rmSync(lockFile(home), { force: true });
  } catch {
    /* none */
  }
}

module.exports = { homeDir, lockFile, holder, claim, release };

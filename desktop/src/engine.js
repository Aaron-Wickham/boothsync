// The engine's life with the app's: started on a free port when the app opens (or an engine already
// running from BoothSync.command is used, never a second one on the same projects), its output kept
// in the app's logs, stopped when the app quits: the engine and everything it started (ffmpeg), as one
// process group.
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { app } = require("electron");
const { engineCommand } = require("./config");
const { rotateLog, tailLog } = require("./logfile");
const { enginePlan, scratchRun } = require("./rules");

const BROWSER_PORT = 8765; // scripts/start.sh, and the app's own when free

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

function healthy(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/health", timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * An engine's answer to a request that carries this launch's key: its HTTP status (200 from an engine
 * with no key of its own or with this one, 403 from one started with another key), null when none.
 */
function probe(port, token, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/defaults", timeout: timeoutMs, headers: { "x-boothsync-token": token || "" } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? null);
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

/** Signal a whole process group (the engine and what it started); false when there is none left. */
function killGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function waitHealthy(port, ms, child) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child && child.exitCode !== null) return false;
    if (await healthy(port)) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

class Engine {
  constructor(cfg, onExit) {
    this.cfg = cfg;
    this.onExit = onExit;
    this.child = null;
    this.port = null;
    this.shared = false; // using an engine this app didn't start
    this.stopping = false;
    this.ready = false; // came up healthy: only then is its exit a crash to tell the user about
    this.logPath = path.join(app.getPath("logs"), "engine.log");
  }

  /** The port the app talks to. Throws with the log's tail when the engine doesn't come up. */
  async start() {
    this.stopping = false;
    this.ready = false;
    this.shared = false;
    this.child = null;
    // an engine already on the usual port is used only if it takes this launch's key (BoothSync.command's
    // has none). One that refuses is a leftover or someone else's: ours starts beside it.
    // a scratch run never asks: its engine is always its own
    const scratch = scratchRun(app.isPackaged, process.env);
    const up = scratch ? false : await healthy(BROWSER_PORT);
    const plan = scratch ? "other" : enginePlan({
      healthy: up,
      probe: up ? await probe(BROWSER_PORT, this.cfg.token) : null,
      free: up ? false : await portFree(BROWSER_PORT),
    });
    if (plan === "adopt") {
      this.port = BROWSER_PORT;
      this.shared = true;
      this.ready = true;
      return this.port;
    }
    // the usual port when it's free: the page's address stays the same from launch to launch, so what
    // it remembers (tours seen, tabs, view choices: stored per address) is kept from one launch to the
    // next; a random one only when something else has it
    this.port = plan === "usual" ? BROWSER_PORT : (scratch?.port && (await portFree(scratch.port)) ? scratch.port : await freePort());
    const { cmd, args, cwd, env } = engineCommand(this.cfg, this.port);
    if (!fs.existsSync(cmd)) {
      throw new Error(this.cfg.mode === "bundled" || this.cfg.mode === "runtime"
        ? "Part of BoothSync is missing. Download it again and replace the copy in Applications."
        : `BoothSync's engine isn't set up at ${cmd}. Run scripts/setup.sh in the BoothSync folder.`);
    }
    fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
    rotateLog(this.logPath);
    const log = fs.openSync(this.logPath, "a");
    fs.writeSync(log, `\n--- ${new Date().toISOString()} starting engine on ${this.port}${up ? " (the usual port's engine refused this launch's key)" : ""}\n`);
    // its own process group (detached), so stopping it stops the ffmpeg it started too
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", log, log], detached: true });
    this.child = child;
    let gone = false;
    const ended = (code, signal) => {
      if (gone) return;
      gone = true;
      try {
        fs.closeSync(log);
      } catch {
        /* already closed */
      }
      if (child.pid) killGroup(child.pid, "SIGKILL"); // anything it left running
      // one error path: before it was ever healthy, start() below reports the failure itself
      if (this.child !== child) return;
      const crashed = this.ready && !this.stopping;
      this.ready = false;
      if (crashed) this.onExit?.(code, signal);
    };
    child.on("exit", ended);
    child.on("error", (err) => {
      try {
        fs.writeSync(log, `couldn't run the engine: ${err.message}\n`);
      } catch {
        /* the log is closed */
      }
      ended(null, "error");
    });
    if (!(await waitHealthy(this.port, 90_000, child))) {
      const stopped = this.stopping; // the app is quitting: not a failure to report
      await this.stop();
      const err = new Error(`BoothSync's engine didn't start.\n\n${this.tail()}`);
      err.stopped = stopped;
      throw err;
    }
    this.ready = true;
    return this.port;
  }

  tail(lines = 15) {
    return tailLog(this.logPath, lines);
  }

  /** Stop the engine this app started, and what it started (gracefully, then for good after 5 s). */
  stop() {
    this.stopping = true;
    const child = this.child;
    if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const kill = setTimeout(() => killGroup(child.pid, "SIGKILL") || child.kill("SIGKILL"), 5000);
      child.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      if (!killGroup(child.pid, "SIGTERM")) child.kill("SIGTERM");
    });
  }

  /** The last resort, when the app is going down without a clean quit: no waiting. */
  killNow() {
    const child = this.child;
    if (this.shared || !child || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    this.stopping = true;
    killGroup(child.pid, "SIGKILL");
  }
}

module.exports = { Engine, healthy, probe };

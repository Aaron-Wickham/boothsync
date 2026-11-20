// The engine's life with the app's: started on a free port when the app opens (or an engine already
// running from MultiCut.command is used, never a second one on the same projects), its output kept
// in the app's logs, stopped when the app quits.
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { app } = require("electron");
const { engineCommand } = require("./config");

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
    this.logPath = path.join(app.getPath("logs"), "engine.log");
  }

  /** The port the app talks to. Throws with the log's tail when the engine doesn't come up. */
  async start() {
    if (await healthy(BROWSER_PORT)) {
      this.port = BROWSER_PORT;
      this.shared = true;
      return this.port;
    }
    // the usual port when it's free: the page's address stays the same from launch to launch, so what
    // it remembers (tours seen, tabs, view choices: stored per address) is kept from one launch to the
    // next; a random one only when something else has it
    this.port = (await portFree(BROWSER_PORT)) ? BROWSER_PORT : await freePort();
    const { cmd, args, cwd, env } = engineCommand(this.cfg, this.port);
    if (!fs.existsSync(cmd)) {
      throw new Error(this.cfg.mode === "bundled"
        ? "Part of MultiCut is missing. Download it again and replace the copy in Applications."
        : `MultiCut's engine isn't set up at ${cmd}. Run scripts/setup.sh in the MultiCut folder.`);
    }
    fs.mkdirSync(path.dirname(this.logPath), { recursive: true });
    const log = fs.openSync(this.logPath, "a");
    fs.writeSync(log, `\n--- ${new Date().toISOString()} starting engine on ${this.port}\n`);
    this.child = spawn(cmd, args, { cwd, env, stdio: ["ignore", log, log], detached: false });
    this.child.on("exit", (code, signal) => {
      fs.closeSync(log);
      if (!this.stopping) this.onExit?.(code, signal);
    });
    if (!(await waitHealthy(this.port, 90_000, this.child))) {
      this.stop();
      throw new Error(`MultiCut's engine didn't start.\n\n${this.tail()}`);
    }
    return this.port;
  }

  tail(lines = 15) {
    try {
      return fs.readFileSync(this.logPath, "utf8").trim().split("\n").slice(-lines).join("\n");
    } catch {
      return "";
    }
  }

  /** Stop the engine this app started (gracefully, then for good after 5 s). */
  stop() {
    if (!this.child || this.child.exitCode !== null) return Promise.resolve();
    this.stopping = true;
    const child = this.child;
    return new Promise((resolve) => {
      const kill = setTimeout(() => child.kill("SIGKILL"), 5000);
      child.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }
}

module.exports = { Engine, healthy };

// Where the engine comes from. One switch between running it from the BoothSync source folder
// ("repo", for now: this Mac only), running the copy bundled inside the app ("bundled", the full
// installer: the engine frozen with its Python, ffmpeg and the models inside the app), and running the
// runtime pack the small installer downloads once ("runtime": the frozen libraries, ffmpeg and models,
// with BoothSync's own code in the app; unpacked into ~/Library/Application Support/BoothSync/runtime/<key>/ by src/runtime.js; main.js sets
// `runtimeDir` once it is there).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");
const { scratchRun } = require("./rules");

/** {mode, repo?} from the packaged app's resources/engine.json, else the source folder this runs from. */
function engineConfig() {
  const packed = path.join(process.resourcesPath || "", "engine.json");
  if (app.isPackaged && fs.existsSync(packed)) return JSON.parse(fs.readFileSync(packed, "utf8"));
  return { mode: "repo", repo: path.resolve(__dirname, "..", "..") };
}

/** The command that runs the engine on `port`, and the environment it needs. */
function engineCommand(cfg, port) {
  const env = { ...process.env, BOOTHSYNC_PORT: String(port), PYTHONUNBUFFERED: "1" };
  if (cfg.token) env.BOOTHSYNC_TOKEN = cfg.token; // this launch's key (main.js): only BoothSync's windows reach the engine
  if (cfg.mode === "bundled" || cfg.mode === "runtime") {
    // the full installer has it all in the app; the small one has the screens, the pack the rest
    const root = cfg.mode === "runtime" ? cfg.runtimeDir : process.resourcesPath;
    if (!root) throw new Error("BoothSync's engine hasn't been downloaded yet.");
    const dir = path.join(root, "engine");
    env.BOOTHSYNC_UI_DIST = path.join(process.resourcesPath, "ui");
    env.BOOTHSYNC_BUNDLED_MODELS = path.join(root, "models");
    if (cfg.mode === "runtime") {
      // the pack is the libraries; BoothSync's own code is in the app, so an update to it is a small one
      env.BOOTHSYNC_CODE = path.join(process.resourcesPath, "code");
      env.BOOTHSYNC_CODE_CACHE = path.join(root, "code-cache"); // compiled once: never written into the signed app
    }
    // the app's own ffmpeg and ffprobe come first: nothing installed on the Mac is needed
    env.PATH = [path.join(root, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter);
    return { cmd: path.join(dir, "boothsync-engine"), args: ["--host", "127.0.0.1", "--port", String(port)], cwd: dir, env };
  }
  const engine = path.join(cfg.repo, "engine");
  const python = path.join(engine, ".venv", "bin", "python");
  env.BOOTHSYNC_UI_DIST = scratchRun(app.isPackaged, process.env)?.ui ?? path.join(cfg.repo, "ui", "dist");
  // the same entry point as the shared app's engine, from source: it watches for the app going away
  // (a force quit, a crash) and leaves with it instead of keeping the port
  const entry = path.join(engine, "packaging", "boothsync_engine.py");
  if (fs.existsSync(entry)) {
    env.PYTHONPATH = [path.join(engine, "src"), process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
    return { cmd: python, args: [entry, "--source", "--host", "127.0.0.1", "--port", String(port)], cwd: engine, env };
  }
  return {
    cmd: python,
    args: ["-m", "uvicorn", "--app-dir", path.join(engine, "src"), "boothsync.app:create_app", "--factory",
           "--host", "127.0.0.1", "--port", String(port)],
    cwd: engine,
    env,
  };
}

module.exports = { engineConfig, engineCommand };

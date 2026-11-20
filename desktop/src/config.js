// Where the engine comes from. One switch between running it from the MultiCut source folder
// ("repo", for now: this Mac only) and running the copy bundled inside the app ("bundled", for
// sharing or selling: the engine frozen with its Python, models fetched on first run).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

/** {mode, repo?} from the packaged app's resources/engine.json, else the source folder this runs from. */
function engineConfig() {
  const packed = path.join(process.resourcesPath || "", "engine.json");
  if (app.isPackaged && fs.existsSync(packed)) return JSON.parse(fs.readFileSync(packed, "utf8"));
  return { mode: "repo", repo: path.resolve(__dirname, "..", "..") };
}

/** The command that runs the engine on `port`, and the environment it needs. */
function engineCommand(cfg, port) {
  const env = { ...process.env, SETCUT_PORT: String(port), PYTHONUNBUFFERED: "1" };
  if (cfg.token) env.SETCUT_TOKEN = cfg.token; // this launch's key (main.js): only MultiCut's windows reach the engine
  if (cfg.mode === "bundled") {
    const dir = path.join(process.resourcesPath, "engine");
    env.SETCUT_UI_DIST = path.join(process.resourcesPath, "ui");
    env.SETCUT_BUNDLED_MODELS = path.join(process.resourcesPath, "models");
    // the app's own ffmpeg and ffprobe come first: nothing installed on the Mac is needed
    env.PATH = [path.join(process.resourcesPath, "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(path.delimiter);
    return { cmd: path.join(dir, "multicut-engine"), args: ["--host", "127.0.0.1", "--port", String(port)], cwd: dir, env };
  }
  const engine = path.join(cfg.repo, "engine");
  env.SETCUT_UI_DIST = path.join(cfg.repo, "ui", "dist");
  return {
    cmd: path.join(engine, ".venv", "bin", "python"),
    args: ["-m", "uvicorn", "--app-dir", path.join(engine, "src"), "setcut.app:create_app", "--factory",
           "--host", "127.0.0.1", "--port", String(port)],
    cwd: engine,
    env,
  };
}

module.exports = { engineConfig, engineCommand };

// MultiCut became BoothSync: a new name is a new settings folder (~/Library/Application Support/BoothSync).
// On BoothSync's first launch, MultiCut's folder is copied into it, so the window, recent projects and
// what the screens remember come along. A copy, never a move: MultiCut still opens as it was until it's
// deleted. Skipped: the runtime (large, and fetched again when needed) and Chromium's locks of a running app.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const SKIP = new Set(["runtime", "SingletonLock", "SingletonCookie", "SingletonSocket", "RunningChromeVersion"]);

/**
 * Copy `<appData>/<from>` to `<appData>/<to>` when `to` doesn't exist yet. Returns true when it copied.
 * Never throws: a copy that fails leaves BoothSync to start fresh.
 */
function carryOver(appData, from = "MultiCut", to = "BoothSync") {
  const src = path.join(appData, from);
  const dst = path.join(appData, to);
  try {
    if (fs.existsSync(dst) || !fs.statSync(src).isDirectory()) return false;
    const part = `${dst}.copying`;
    fs.rmSync(part, { recursive: true, force: true });
    fs.cpSync(src, part, { recursive: true, filter: (p) => !SKIP.has(path.basename(p)), verbatimSymlinks: true });
    fs.renameSync(part, dst); // only a whole copy counts
    return true;
  } catch {
    return false;
  }
}

module.exports = { carryOver };

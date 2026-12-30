// Puts the built BoothSync.app in ~/Applications (this user's own Applications folder: no admin).
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * Put `built` at `dest`. Copied whole beside it first, then swapped by name: BoothSync opened meanwhile is the old
 * one or the new one, never half of each, and a copy that fails leaves the old one.
 */
// Spotlight or Finder can put a file back into a folder while it is being removed (ENOTEMPTY): try again a few times
const GONE = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 };

function install(built, dest) {
  const dir = path.dirname(dest);
  const next = path.join(dir, `.${path.basename(dest)}.new`);
  const old = path.join(dir, `.${path.basename(dest)}.old`);
  fs.mkdirSync(dir, { recursive: true });
  // a swap that was cut off between its two renames: the old one goes back
  if (!fs.existsSync(dest) && fs.existsSync(old)) fs.renameSync(old, dest);
  for (const left of [next, old]) fs.rmSync(left, GONE);
  try {
    fs.cpSync(built, next, { recursive: true, verbatimSymlinks: true });
  } catch (err) {
    fs.rmSync(next, GONE);
    throw err;
  }
  if (fs.existsSync(dest)) fs.renameSync(dest, old);
  fs.renameSync(next, dest);
  fs.rmSync(old, GONE);
}

module.exports = { install };

if (require.main === module) {
  const dist = path.join(__dirname, "..", "dist");
  const built = fs.readdirSync(dist).map((d) => path.join(dist, d, "BoothSync.app")).find((p) => fs.existsSync(p));
  if (!built) throw new Error("No BoothSync.app built in dist/. Run npm run pack first.");
  const dest = path.join(os.homedir(), "Applications", "BoothSync.app");
  install(built, dest);
  // the build's own copy goes: Spotlight would list it as a second BoothSync that never updates
  fs.rmSync(path.dirname(built), GONE);
  console.log("Installed", dest);
}

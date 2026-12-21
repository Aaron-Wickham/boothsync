// Puts the built BoothSync.app in ~/Applications (this user's own Applications folder: no admin).
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const dist = path.join(__dirname, "..", "dist");
const built = fs.readdirSync(dist).map((d) => path.join(dist, d, "BoothSync.app")).find((p) => fs.existsSync(p));
if (!built) throw new Error("No BoothSync.app built in dist/. Run npm run pack first.");
const dest = path.join(os.homedir(), "Applications", "BoothSync.app");
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.rmSync(dest, { recursive: true, force: true });
fs.cpSync(built, dest, { recursive: true, verbatimSymlinks: true });
// the build's own copy goes: Spotlight would list it as a second BoothSync that never updates
fs.rmSync(path.dirname(built), { recursive: true, force: true });
console.log("Installed", dest);

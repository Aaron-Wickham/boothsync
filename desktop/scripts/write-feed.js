// node scripts/write-feed.js https://your-site/downloads/ ["What's new, one line"]
// Writes dist/latest.json for the .dmg just built: upload both, and set package.json "updateFeed" to
// that latest.json's address (once) so every copy of MultiCut can tell when a newer one is out. The
// download page (site/) reads the same file beside it: its button, version line, size and notes.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const pkg = require("../package.json");
const version = process.env.MULTICUT_VERSION || pkg.version; // the auto-release numbers each build
const base = process.argv[2];
if (!base || !/^https:\/\//.test(base)) throw new Error("Give the https address the .dmg will be uploaded to.");
const dmg = `MultiCut-${version}-arm64.dmg`;
const dmgPath = path.join(__dirname, "..", "dist", dmg);
if (!fs.existsSync(dmgPath)) throw new Error(`No dist/${dmg}. Run npm run dist first.`);
const feed = {
  version,
  url: new URL(dmg, base.endsWith("/") ? base : base + "/").href,
  notes: process.argv[3] || "",
  size: fs.statSync(dmgPath).size, // bytes, for the download page ("556 MB"); the app doesn't need it
};
fs.writeFileSync(path.join(__dirname, "..", "dist", "latest.json"), JSON.stringify(feed, null, 2) + "\n");
console.log("dist/latest.json:", feed);

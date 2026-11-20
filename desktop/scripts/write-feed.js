// node scripts/write-feed.js https://your-site/downloads/ ["What's new, one line"]
// Writes dist/latest.json for the .dmg just built: upload both, and set package.json "updateFeed" to
// that latest.json's address (once) so every copy of MultiCut can tell when a newer one is out.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const pkg = require("../package.json");
const base = process.argv[2];
if (!base || !/^https:\/\//.test(base)) throw new Error("Give the https address the .dmg will be uploaded to.");
const dmg = `MultiCut-${pkg.version}-arm64.dmg`;
if (!fs.existsSync(path.join(__dirname, "..", "dist", dmg))) throw new Error(`No dist/${dmg}. Run npm run dist first.`);
const feed = { version: pkg.version, url: new URL(dmg, base.endsWith("/") ? base : base + "/").href, notes: process.argv[3] || "" };
fs.writeFileSync(path.join(__dirname, "..", "dist", "latest.json"), JSON.stringify(feed, null, 2) + "\n");
console.log("dist/latest.json:", feed);

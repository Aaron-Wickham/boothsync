// Writes build/engine.json, which the packaged app reads (src/config.js): "repo" runs the engine
// from this BoothSync folder (this Mac only); "bundled" (for sharing) runs the frozen engine
// shipped in the app's resources (see README "Sharing BoothSync").
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const mode = process.argv[2] || "repo";
const out = mode === "repo" ? { mode, repo: path.resolve(__dirname, "..", "..") } : { mode };
fs.writeFileSync(path.join(__dirname, "..", "build", "engine.json"), JSON.stringify(out, null, 2) + "\n");
console.log("engine.json:", out);

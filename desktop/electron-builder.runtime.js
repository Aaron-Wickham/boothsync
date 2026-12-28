// The small installer (npm run dist:runtime): the app, its screens and BoothSync's own engine code. The engine's
// libraries (frozen), ffmpeg and the models are the runtime pack (scripts/runtime-pack.js), downloaded on first launch into
// ~/Library/Application Support/BoothSync/runtime/<key>/ (src/runtime.js). build/engine.json, written by
// `runtime-pack.js pack`, names that pack and its SHA-256. Not yet what the auto-release ships: the full
// installer (electron-builder.bundled.js, npm run dist) stays the default until this is proven.
"use strict";
const bundled = require("./electron-builder.bundled.js");
const base = require("./package.json").build;

module.exports = {
  ...bundled,
  extraResources: [...base.extraResources, { from: "../ui/dist", to: "ui" }, { from: "../engine/src", to: "code", filter: ["**/*", "!**/__pycache__/**", "!**/*.egg-info/**"] }],
};

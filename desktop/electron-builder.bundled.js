// The shareable build (npm run dist): package.json's "build" plus everything the app needs to run on
// a Mac with nothing installed — the frozen engine, ffmpeg/ffprobe, the analysis models and the built UI — as a .dmg.
"use strict";
const base = require("./package.json").build;

module.exports = {
  ...base,
  // the auto-release (scripts/auto-release.sh) numbers each build: 1.0.<merges to main since 1.0>
  ...((process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION) ? { extraMetadata: { version: process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION } } : {}),
  extraResources: [
    ...base.extraResources,
    { from: "build/engine", to: "engine" },
    { from: "build/bin", to: "bin" },
    { from: "build/models", to: "models" },
    { from: "../ui/dist", to: "ui" },
  ],
  mac: {
    ...base.mac,
    target: [{ target: "dmg", arch: ["arm64"] }],
    // ad-hoc until there is an Apple Developer ID: set identity to it, hardenedRuntime true, and notarize
    identity: "-",
    minimumSystemVersion: "13.0",
  },
  dmg: {
    title: "BoothSync",
    format: "ULFO", // lzfse: much faster to make than the default zlib (UDZO), and smaller; macOS 10.11+
    background: "build/background.tiff", // npm run art draws it (1x and 2x) from build/dmg-background.html
    iconSize: 96,
    artifactName: "BoothSync-${version}-arm64.${ext}",
    contents: [
      { x: 150, y: 190, type: "file" },
      { x: 390, y: 190, type: "link", path: "/Applications" },
    ],
    window: { width: 540, height: 380 },
  },
};

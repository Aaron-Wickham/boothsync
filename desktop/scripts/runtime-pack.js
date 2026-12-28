// The runtime pack, build side (the app's side is src/runtime.js). After the engine, ffmpeg and the models
// are built (build/engine, build/bin, build/models), `npm run dist:runtime` runs
//
//   node scripts/runtime-pack.js pack
//
// which puts them in one archive, build/runtime/<key>/boothsync-runtime-<key>.tar.gz, with its manifest
// (runtime.json: key, url, sha256, size), and writes build/engine.json {mode: "runtime", runtime: manifest}
// for the small installer. The pack is published once per key as its own release of the releases repo
// (tag runtime-<key>, never "latest"; scripts/auto-release.sh). A key that is already published is not
// packed or uploaded again: the auto-release puts that release's runtime.json in build/runtime/<key>/
// first, and `pack` then uses it as it is (the app checks the archive against that SHA-256).
//
//   node scripts/runtime-pack.js key    the key, for the auto-release (fails when the inputs aren't committed)
//
// The key: the engine's packaging, pyproject and lock file, and build-models.sh, build-ffmpeg.sh and
// build-color.sh with native/color (they pin the weights, ffmpeg and the color program), all as committed; and which
// modules BoothSync's code imports, which decides the libraries the freeze takes in. The code itself is in the app
// (electron-builder.runtime.js), so most updates keep the pack they have.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { sha256File } = require("./write-feed");

const RELEASES = "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/";
const DESKTOP = path.join(__dirname, "..");
const REPO = path.join(DESKTOP, "..");
const ENGINE_INPUTS = ["engine/packaging", "engine/pyproject.toml", "engine/uv.lock"];
const CODE = "engine/src"; // in the app, not the pack: only which modules it imports counts here
const EXTRA_INPUTS = ["desktop/scripts/build-models.sh", "desktop/scripts/build-ffmpeg.sh", "desktop/scripts/build-color.sh", "desktop/native/color"];
const CONTENTS = ["engine", "models", "bin"];

/** The pack's key from the two rev-parse outputs and what the code imports: 16 hex characters. */
function packKey(engineRevs, extraRevs, imports) {
  return crypto.createHash("sha256").update(`boothsync-runtime-v2\n${engineRevs}\n${extraRevs}\n${imports}`).digest("hex").slice(0, 16);
}

/** Every module the Python code in `places` imports from elsewhere (engine/packaging/imports.py). */
const importsOf = (places) =>
  execFileSync("uv", ["run", "--no-project", "--python", "3.12", "python", "-I", path.join(REPO, "engine", "packaging", "imports.py"), ...places], { encoding: "utf8" });

const releaseTag = (key) => `runtime-${key}`;
const assetName = (key) => `boothsync-runtime-${key}.tar.gz`;
const assetUrl = (key) => `${RELEASES}${releaseTag(key)}/${assetName(key)}`;
const manifestFor = ({ key, sha256, size }) => ({ key, url: assetUrl(key), sha256, size });
const engineJson = (manifest) => ({ mode: "runtime", runtime: manifest });

/** The key of what is committed now; throws when an input has uncommitted changes (no key then). */
function currentKey(repo = REPO) {
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const dirty = git("status", "--porcelain", "--", CODE, ...ENGINE_INPUTS, ...EXTRA_INPUTS).trim();
  if (dirty) throw new Error(`The runtime pack is keyed by committed code; these have changes:\n${dirty}`);
  return packKey(git("rev-parse", ...ENGINE_INPUTS.map((p) => `HEAD:${p}`)), git("rev-parse", ...EXTRA_INPUTS.map((p) => `HEAD:${p}`)),
    importsOf([path.join(repo, CODE), path.join(repo, "engine", "packaging", "boothsync_engine.py")]));
}

/**
 * Pack build/{engine,models,bin} for `key` (or reuse the manifest already in build/runtime/<key>/), then
 * write build/engine.json. Returns {manifest, archive (null when the published one is reused), reused}.
 */
function pack({ build = path.join(DESKTOP, "build"), key, tar = "/usr/bin/tar" }) {
  if (!/^[0-9a-f]{16}$/.test(key || "")) throw new Error(`not a runtime key: ${key}`);
  const dir = path.join(build, "runtime", key);
  const manifestFile = path.join(dir, "runtime.json");
  const archive = path.join(dir, assetName(key));
  let manifest = null;
  let reused = false;
  if (fs.existsSync(manifestFile)) {
    const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (m.key === key && /^[0-9a-f]{64}$/.test(m.sha256 || "")) {
      manifest = manifestFor(m);
      reused = true;
    }
  }
  if (!manifest) {
    for (const need of [path.join("engine", "boothsync-engine"), path.join("models", ".complete"), path.join("bin", "ffmpeg"), path.join("bin", "boothsync-color")]) {
      if (!fs.existsSync(path.join(build, need))) throw new Error(`build/${need} is missing: build the engine, models and ffmpeg first`);
    }
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${archive}.tmp`;
    const r = spawnSync(tar, ["-czf", tmp, "-C", build, ...CONTENTS], { stdio: ["ignore", "inherit", "inherit"] });
    if (r.status !== 0) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`tar failed (${r.status ?? r.error?.message})`);
    }
    fs.renameSync(tmp, archive);
    manifest = manifestFor({ key, sha256: sha256File(archive), size: fs.statSync(archive).size });
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
  }
  fs.writeFileSync(path.join(build, "engine.json"), JSON.stringify(engineJson(manifest), null, 2) + "\n");
  return { manifest, archive: fs.existsSync(archive) ? archive : null, reused };
}

module.exports = { packKey, importsOf, ENGINE_INPUTS, releaseTag, assetName, assetUrl, manifestFor, engineJson, currentKey, pack, sha256File };

if (require.main === module) {
  const cmd = process.argv[2];
  if (cmd === "key") console.log(currentKey());
  else if (cmd === "pack") {
    const { manifest, reused } = pack({ key: process.argv[3] || currentKey() });
    console.log(`runtime pack ${manifest.key}${reused ? " (already made: reused)" : ""}:`, manifest);
  } else {
    console.error("usage: node scripts/runtime-pack.js key | pack [key]");
    process.exit(2);
  }
}

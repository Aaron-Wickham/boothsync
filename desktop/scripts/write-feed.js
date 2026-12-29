// node scripts/write-feed.js https://your-site/downloads/ ["What's new, one line"]
// Writes dist/latest.json for the .dmg just built: upload both, and set package.json "updateFeed" to
// that latest.json's address (once) so every copy of BoothSync can tell when a newer one is out. The
// download page (site/) reads the same file beside it: its button, version line, size, notes and the
// .dmg's SHA-256 (`sha256`, shown under the button so a download can be checked with `shasum -a 256`).
// The auto-release puts the same checksum in the release's notes on GitHub (`checksumLine`).
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** The SHA-256 of a file, as `shasum -a 256` prints it, read in 1 MB pieces (a .dmg is ~500 MB). */
function sha256File(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(1 << 20);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** latest.json for the .dmg at `dmgPath`, uploaded to `base`. */
function feedFor({ version, base, notes = "", dmgPath }) {
  if (!base || !/^https:\/\//.test(base)) throw new Error("Give the https address the .dmg will be uploaded to.");
  if (!fs.existsSync(dmgPath)) throw new Error(`No ${path.basename(dmgPath)}. Run npm run dist first.`);
  return {
    product: require("../package.json").productName, // a copy of MultiCut reads this and says it's now BoothSync
    version,
    url: new URL(path.basename(dmgPath), base.endsWith("/") ? base : base + "/").href,
    notes,
    size: fs.statSync(dmgPath).size, // bytes, for the download page ("556 MB"); the app doesn't need it
    sha256: sha256File(dmgPath), // for the download page; the app never downloads, so it never checks it
  };
}

/** The line the release's notes on GitHub end with. */
const checksumLine = (sha256, file) => `SHA-256 of ${file}: \`${sha256}\``;

module.exports = { feedFor, checksumLine, sha256File };

if (require.main === module) {
  const pkg = require("../package.json");
  const version = process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION || pkg.version; // the auto-release numbers each build
  const dist = process.env.BOOTHSYNC_DIST || path.join(__dirname, "..", "dist"); // the tests write into a folder of their own
  const dmgPath = path.join(dist, `BoothSync-${version}-arm64.dmg`);
  const feed = feedFor({ version, base: process.argv[2], notes: process.argv[3] || "", dmgPath });
  fs.writeFileSync(path.join(dist, "latest.json"), JSON.stringify(feed, null, 2) + "\n");
  console.log("dist/latest.json:", feed);
}

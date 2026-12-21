// node --test test/  (npm test): latest.json (scripts/write-feed.js): the download, its size and its SHA-256
// (shown on the download page and at the end of the release's notes on GitHub).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { feedFor, checksumLine, sha256File } = require("../scripts/write-feed.js");

function fakeDmg(t, bytes = crypto.randomBytes(3 * 1024 * 1024 + 17)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-feed-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "BoothSync-0.1.70-arm64.dmg");
  fs.writeFileSync(file, bytes);
  return { file, bytes, dir };
}

test("the feed names the download, its size and its SHA-256", (t) => {
  const { file, bytes } = fakeDmg(t);
  const feed = feedFor({ version: "0.1.70", base: "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v0.1.70", notes: "Faster.", dmgPath: file });
  assert.deepEqual(Object.keys(feed), ["product", "version", "url", "notes", "size", "sha256"]);
  assert.equal(feed.product, "BoothSync"); // copies of MultiCut read this and say it was renamed
  assert.equal(feed.url, "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v0.1.70/BoothSync-0.1.70-arm64.dmg");
  assert.equal(feed.size, bytes.length);
  // read in pieces (a .dmg is ~500 MB), the same as hashing it whole, and as shasum -a 256 says
  assert.equal(feed.sha256, crypto.createHash("sha256").update(bytes).digest("hex"));
  const shasum = spawnSync("shasum", ["-a", "256", file], { encoding: "utf8" });
  if (shasum.status === 0) assert.equal(shasum.stdout.split(" ")[0], feed.sha256);
  assert.match(feed.sha256, /^[0-9a-f]{64}$/);
});

test("the release notes end with the checksum line", (t) => {
  const { file } = fakeDmg(t, Buffer.from("x"));
  const line = checksumLine(sha256File(file), "BoothSync-0.1.70-arm64.dmg");
  assert.equal(line, "SHA-256 of BoothSync-0.1.70-arm64.dmg: `2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881`");
});

test("no https address or no .dmg is an error", (t) => {
  const { file, dir } = fakeDmg(t);
  assert.throws(() => feedFor({ version: "1", base: "http://x/", dmgPath: file }), /https/);
  assert.throws(() => feedFor({ version: "1", base: "https://x/", dmgPath: path.join(dir, "none.dmg") }), /Run npm run dist/);
});

test("the command writes dist/latest.json as before, now with the checksum", (t) => {
  const dist = path.join(__dirname, "..", "dist");
  const version = "0.0.0-feedtest";
  const dmg = path.join(dist, `BoothSync-${version}-arm64.dmg`);
  const latest = path.join(dist, "latest.json");
  const before = fs.existsSync(latest) ? fs.readFileSync(latest) : null;
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(dmg, "dmg");
  t.after(() => {
    fs.rmSync(dmg, { force: true });
    if (before) fs.writeFileSync(latest, before);
    else fs.rmSync(latest, { force: true });
  });
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "write-feed.js"), "https://example.com/d/", "Notes"], { encoding: "utf8", env: { ...process.env, BOOTHSYNC_VERSION: version } });
  assert.equal(r.status, 0, r.stderr);
  const feed = JSON.parse(fs.readFileSync(latest, "utf8"));
  assert.equal(feed.sha256, crypto.createHash("sha256").update("dmg").digest("hex"));
  assert.equal(feed.url, `https://example.com/d/BoothSync-${version}-arm64.dmg`);
});

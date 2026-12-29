// node --test test/  (npm test): this Mac's copy is swapped whole (scripts/install-local.js), in scratch folders
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { install } = require("../scripts/install-local.js");

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-install-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const built = path.join(dir, "dist", "BoothSync.app");
  const apps = path.join(dir, "Applications");
  const dest = path.join(apps, "BoothSync.app");
  fs.mkdirSync(built, { recursive: true });
  fs.writeFileSync(path.join(built, "v"), "new");
  fs.symlinkSync("v", path.join(built, "link")); // the frameworks inside an app are full of these
  return { built, apps, dest };
}

test("the new copy replaces the old one, links and all, with nothing left beside it", (t) => {
  const { built, apps, dest } = setup(t);
  for (const _ of [1, 2]) install(built, dest); // the first install, then one over it
  assert.equal(fs.readFileSync(path.join(dest, "v"), "utf8"), "new");
  assert.equal(fs.readlinkSync(path.join(dest, "link")), "v");
  assert.deepEqual(fs.readdirSync(apps), ["BoothSync.app"]);
});

test("a copy that fails leaves the old one as it was", (t) => {
  const { built, apps, dest } = setup(t);
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "v"), "old");
  assert.throws(() => install(path.join(built, "none"), dest));
  assert.equal(fs.readFileSync(path.join(dest, "v"), "utf8"), "old");
  assert.deepEqual(fs.readdirSync(apps), ["BoothSync.app"]);
});

test("a swap cut off half way is put right by the next one, even if that one fails", (t) => {
  const { built, dest } = setup(t);
  const old = path.join(path.dirname(dest), ".BoothSync.app.old");
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, "v"), "old");
  assert.throws(() => install(path.join(built, "none"), dest));
  assert.equal(fs.readFileSync(path.join(dest, "v"), "utf8"), "old");
});

// node --test test/  (npm test): MultiCut's settings folder carried into BoothSync's
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { carryOver } = require("../src/carryover.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-carry-"));

test("MultiCut's folder is copied to BoothSync's once, without the runtime or locks", () => {
  const root = tmp();
  const old = path.join(root, "MultiCut");
  fs.mkdirSync(path.join(old, "Local Storage", "leveldb"), { recursive: true });
  fs.mkdirSync(path.join(old, "runtime", "abc"), { recursive: true });
  fs.writeFileSync(path.join(old, "window.json"), '{"width":1440}');
  fs.writeFileSync(path.join(old, "Local Storage", "leveldb", "000003.log"), "remembered");
  fs.writeFileSync(path.join(old, "runtime", "abc", "big"), "x");
  fs.writeFileSync(path.join(old, "SingletonLock"), "lock");

  assert.equal(carryOver(root), true);
  const now = path.join(root, "BoothSync");
  assert.equal(fs.readFileSync(path.join(now, "window.json"), "utf8"), '{"width":1440}');
  assert.equal(fs.readFileSync(path.join(now, "Local Storage", "leveldb", "000003.log"), "utf8"), "remembered");
  assert.equal(fs.existsSync(path.join(now, "runtime")), false);
  assert.equal(fs.existsSync(path.join(now, "SingletonLock")), false);
  assert.ok(fs.existsSync(path.join(old, "window.json"))); // a copy: MultiCut keeps its own

  fs.writeFileSync(path.join(now, "window.json"), '{"width":1100}');
  assert.equal(carryOver(root), false); // BoothSync's own folder is never overwritten
  assert.equal(fs.readFileSync(path.join(now, "window.json"), "utf8"), '{"width":1100}');
});

test("no MultiCut folder: nothing to copy", () => {
  const root = tmp();
  assert.equal(carryOver(root), false);
  assert.equal(fs.existsSync(path.join(root, "BoothSync")), false);
});

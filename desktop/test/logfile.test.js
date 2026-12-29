// node --test test/  (npm test): engine.log stays bounded and only its end is read (src/logfile.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { rotateLog } = require("../src/logfile.js");

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "engine.log");
}

test("a log past the limit becomes engine.log.1, replacing the one before", (t) => {
  const log = tmp(t);
  assert.equal(rotateLog(log, 100), false); // no log yet
  fs.writeFileSync(log, "x".repeat(100));
  assert.equal(rotateLog(log, 100), false); // at the limit: kept
  assert.ok(fs.existsSync(log));

  fs.writeFileSync(log, "first".repeat(50));
  assert.equal(rotateLog(log, 100), true);
  assert.equal(fs.existsSync(log), false);
  assert.equal(fs.readFileSync(`${log}.1`, "utf8"), "first".repeat(50));

  fs.writeFileSync(log, "second".repeat(50));
  assert.equal(rotateLog(log, 100), true);
  assert.equal(fs.readFileSync(`${log}.1`, "utf8"), "second".repeat(50)); // one kept, never a pile
  assert.deepEqual(fs.readdirSync(path.dirname(log)), ["engine.log.1"]);
});

// node --test test/  (npm test): the update check's pure parts, with electron stubbed out
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: {}, dialog: {}, net: {}, shell: {} };
  return load.call(this, request, ...rest);
};
const { compareVersions, newer, renamedTo } = require("../src/updates.js");

test("versions compare as dotted numbers", () => {
  assert.equal(compareVersions("0.10.0", "0.9.3"), 1);
  assert.equal(compareVersions("0.1.0", "0.1"), 0);
  assert.equal(compareVersions("1.0.0-beta", "1.0.0"), 0);
  assert.equal(compareVersions("0.1.0", "0.2.0"), -1);
});

const DMG = "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v0.2.0/BoothSync-0.2.0-arm64.dmg";

test("only a newer version whose download is in BoothSync's releases is offered", () => {
  assert.ok(newer({ version: "0.2.0", url: DMG }, "0.1.0"));
  assert.ok(newer({ version: "0.2.0", url: DMG, notes: "", size: 556_000_000 }, "0.1.0")); // the page's size: ignored
  assert.equal(newer({ version: "0.1.0", url: DMG }, "0.1.0"), null);
  assert.equal(newer({ version: "9.0.0", url: DMG.replace("https:", "http:") }, "0.1.0"), null);
  assert.equal(newer({ version: "9.0.0", url: "https://example.com/BoothSync.dmg" }, "0.1.0"), null); // any other host
  assert.equal(newer({ version: "9.0.0", url: "https://github.com/someone-else/boothsync-releases/releases/download/v9/BoothSync.dmg" }, "0.1.0"), null);
  assert.equal(newer({ version: "9.0.0", url: "https://github.com.evil.com/Aaron-Wickham/boothsync-releases/BoothSync.dmg" }, "0.1.0"), null);
  assert.equal(newer({ version: "9.0.0" }, "0.1.0"), null);
  assert.equal(newer(null, "0.1.0"), null);
});

test("a download in the renamed releases repo is offered too", () => {
  const next = "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v0.2.0/BoothSync-0.2.0-arm64.dmg";
  assert.ok(newer({ version: "0.2.0", url: next, product: "BoothSync" }, "0.1.0"));
});

test("the feed's product names the app it became, only as a plain name", () => {
  assert.equal(renamedTo({ product: "BoothSync" }, "MultiCut"), "BoothSync");
  assert.equal(renamedTo({ product: " BoothSync " }, "MultiCut"), "BoothSync");
  assert.equal(renamedTo({ product: "BoothSync" }, "BoothSync"), null); // same name: a normal update
  assert.equal(renamedTo({}, "MultiCut"), null);
  assert.equal(renamedTo(null, "MultiCut"), null);
  assert.equal(renamedTo({ product: "Click <here>" }, "MultiCut"), null);
  assert.equal(renamedTo({ product: "x".repeat(40) }, "MultiCut"), null);
  assert.equal(renamedTo({ product: 7 }, "MultiCut"), null);
});

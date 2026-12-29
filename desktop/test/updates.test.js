// node --test test/  (npm test): the update check's pure parts, with electron stubbed out
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const asked = []; // what the update check reached: the network, a dialog
let feed = null; // what the feed answers
const electron = {
  app: { isPackaged: true, getName: () => "BoothSync", getVersion: () => "0.0.1", getPath: () => "/nonexistent" },
  dialog: { showMessageBox: async (_w, o) => (asked.push(o.message), { response: 1 }) },
  net: { fetch: async (url) => (asked.push(url), feed ? { ok: true, json: async () => feed } : { ok: false }) },
  shell: { openExternal: (url) => asked.push(url) },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return electron;
  return load.call(this, request, ...rest);
};
const { checkForUpdates, compareVersions, newer, renamedTo } = require("../src/updates.js");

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

test("a scratch copy never reads the feed", async () => {
  const before = { home: process.env.BOOTHSYNC_HOME, port: process.env.BOOTHSYNC_PORT };
  process.env.BOOTHSYNC_HOME = "/tmp/scratch";
  process.env.BOOTHSYNC_PORT = "8790";
  try {
    asked.length = 0;
    await checkForUpdates(null, { quiet: true });
    assert.deepEqual(asked, []);
    await checkForUpdates(null, { quiet: false });
    assert.deepEqual(asked, ["This is a scratch copy of BoothSync. It doesn't check for updates."]);
  } finally {
    for (const [k, v] of [["BOOTHSYNC_HOME", before.home], ["BOOTHSYNC_PORT", before.port]]) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
});

test("a copy left open hears of each new version once", async (t) => {
  // a downloaded copy, not this Mac's own: its engine.json says so
  const was = process.resourcesPath;
  process.resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-res-"));
  fs.writeFileSync(path.join(process.resourcesPath, "engine.json"), '{"mode":"bundled"}');
  t.after(() => {
    fs.rmSync(process.resourcesPath, { recursive: true, force: true });
    process.resourcesPath = was;
  });
  const offers = async (quiet) => {
    asked.length = 0;
    await checkForUpdates(null, { quiet });
    return asked.filter((x) => / is out$/.test(x));
  };
  const at = (version) => ({ version, url: `https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v${version}/BoothSync-${version}-arm64.dmg` });
  feed = at("1.0.1");
  assert.deepEqual(await offers(true), ["BoothSync 1.0.1 is out"]);
  assert.deepEqual(await offers(true), [], "Later: not again this launch");
  assert.deepEqual(await offers(false), ["BoothSync 1.0.1 is out"], "asked from the menu: always");
  feed = at("1.0.2");
  assert.deepEqual(await offers(true), ["BoothSync 1.0.2 is out"]);
});

// node --test test/  (npm test): a scratch run says so, and leaves its note only once a screen is drawn (src/scratch.js)
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { markScratch, sayOpened } = require("../src/scratch.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("the window's title and its page say it is a scratch copy", () => {
  const w = Object.assign(new EventEmitter(), { setTitle: (s) => (w.title = s), webContents: Object.assign(new EventEmitter(), { insertCSS: async (s) => (w.css = s) }) });
  markScratch(w);
  w.emit("page-title-updated", { preventDefault() {} }, "BoothSync");
  w.webContents.emit("dom-ready");
  assert.equal(w.title, "Scratch copy · BoothSync");
  assert.match(w.css, /Scratch copy/);
});

test("the note is left once the engine's page has drawn something", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-scratch-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const note = path.join(folder, "opened");
  let url = "chrome-error://chromewebdata/";
  let drawn = true;
  const w = { isDestroyed: () => false, webContents: { getURL: () => url, executeJavaScript: async () => drawn } };
  sayOpened(w, { origin: "http://127.0.0.1:9000", folder, version: "1.0.9", everyMs: 5 });
  await wait(40);
  assert.ok(!fs.existsSync(note), "an error page is not a screen");
  drawn = false;
  url = "http://127.0.0.1:9000/";
  await wait(40);
  assert.ok(!fs.existsSync(note), "nor is an empty one");
  drawn = true;
  await wait(60);
  assert.equal(fs.readFileSync(note, "utf8"), "1.0.9\n");
});

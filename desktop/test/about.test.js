// node --test test/  (npm test): About BoothSync's rows, with electron stubbed out
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { BrowserWindow: class {}, ipcMain: { handle() {} }, shell: {} };
  return load.call(this, request, ...rest);
};
const { engineLine, homeShort } = require("../src/about.js");

test("the engine row says whether it runs, and on what", () => {
  assert.equal(engineLine({ ok: true, analysis: { ready: true, device: "mps" } }), "Running · Apple GPU");
  assert.equal(engineLine({ ok: true, analysis: { ready: true, device: "cpu" } }), "Running · CPU");
  assert.equal(engineLine({ ok: true }), "Running · CPU");
  assert.equal(engineLine(null), "Not running");
  assert.equal(engineLine({}), "Not running");
});

test("the home folder reads as ~", () => {
  assert.equal(homeShort("/Users/dj/.boothsync/projects", "/Users/dj"), "~/.boothsync/projects");
  assert.equal(homeShort("/Users/dj/.boothsync/projects", "/Users/dj/"), "~/.boothsync/projects");
  assert.equal(homeShort("/Users/dj", "/Users/dj"), "~");
  assert.equal(homeShort("/Users/djx/projects", "/Users/dj"), "/Users/djx/projects");
  assert.equal(homeShort("/Volumes/Sets/projects", "/Users/dj"), "/Volumes/Sets/projects");
  assert.equal(homeShort("/Volumes/Sets", ""), "/Volumes/Sets");
  assert.equal(homeShort(undefined, "/Users/dj"), "");
});

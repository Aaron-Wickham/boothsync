// node --test test/  (npm test): what the page can reach (src/preload.js), with electron stubbed out
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const asked = [];
const heard = new Map();
let bridge;
const electron = {
  contextBridge: { exposeInMainWorld: (name, api) => (bridge = { name, api }) },
  ipcRenderer: {
    invoke: (...a) => (asked.push(["invoke", ...a]), Promise.resolve("answer")),
    send: (...a) => void asked.push(["send", ...a]),
    on: (channel, fn) => heard.set(channel, [...(heard.get(channel) ?? []), fn]),
    removeListener: (channel, fn) => heard.set(channel, heard.get(channel).filter((f) => f !== fn)),
  },
  webUtils: { getPathForFile: (f) => `/real/${f.name}` },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === "electron" ? electron : load.call(this, request, ...rest);
};
require("../src/preload.js");
Module._load = load;

const { api } = bridge;
const main = fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");

test("each thing the page asks for goes to the main process as it was asked", async () => {
  asked.length = 0;
  assert.equal(await api.version(), "answer");
  await api.pick("folder");
  await api.notify("Saved", "Night set.mp4");
  await api.reveal("/v/a.mp4");
  await api.showLogs();
  await api.openSettings();
  api.setMenuState({ projectId: "p1" });
  assert.deepEqual(asked, [["invoke", "app:version"], ["invoke", "app:pick", "folder"], ["invoke", "app:notify", "Saved", "Night set.mp4"],
    ["invoke", "app:reveal", "/v/a.mp4"], ["invoke", "app:logs"], ["invoke", "app:settings"], ["send", "menu:state", { projectId: "p1" }]]);
  // and the main process answers every one of them
  for (const [how, channel] of asked) {
    assert.ok(main.includes(`ipcMain.${how === "invoke" ? "handle" : "on"}("${channel}"`), `nothing in main.js answers ${channel}`);
  }
});

test("a dropped file says where it is", () => assert.equal(api.pathForFile({ name: "a.mp4" }), "/real/a.mp4"));

test("a menu choice reaches the page without Electron's event, until it stops listening", () => {
  const got = [];
  const stop = api.onMenu((...a) => got.push(a));
  const other = api.onMenu(() => {});
  const choose = (...a) => heard.get("menu:action").forEach((fn) => fn({ sender: "electron" }, ...a));
  choose("view.zoom", 2);
  assert.deepEqual(got, [["view.zoom", 2]]);
  stop();
  choose("view.zoom", 3);
  assert.equal(got.length, 1);
  assert.equal(heard.get("menu:action").length, 1); // the other one still listens
  other();
  assert.match(main, /webContents\.send\("menu:action", id, arg\)/);
});

test("the page is given these and nothing else: no Node, no Electron", () => {
  assert.equal(bridge.name, "boothsync");
  assert.equal(api.isApp, true);
  assert.deepEqual(Object.keys(api).sort(), ["isApp", "notify", "onMenu", "openSettings", "pathForFile", "pick", "reveal", "setMenuState", "showLogs", "version"]);
  const types = fs.readFileSync(path.join(__dirname, "../../ui/src/lib/desktop.ts"), "utf8");
  for (const name of Object.keys(api)) assert.match(types, new RegExp(`^\\s+${name}\\??[:(]`, "m"), `${name} is not in the UI's DesktopBridge`);
});

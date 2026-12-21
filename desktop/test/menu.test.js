// node --test test/  (npm test): the Edit menu follows the window in front (electron stubbed out)
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { app: { name: "BoothSync" }, Menu: { buildFromTemplate: (t) => t, setApplicationMenu() {} } };
  return load.call(this, request, ...rest);
};
const { buildMenu } = require("../src/menu.js");

const base = { state: { undoLabel: "Move Drop 2" }, recent: [], openSettings() {}, openAbout() {}, showLogs() {}, reveal() {}, whatsNew() {}, checkUpdates() {}, dev: false };
const editMenu = (o) => buildMenu(o).find((m) => m.label === "Edit").submenu;

test("in the main window, Undo and Redo are the edit's and go to the page", () => {
  const sent = [];
  const edit = editMenu({ ...base, send: (id) => sent.push(id) });
  assert.equal(edit[0].label, "Undo Move Drop 2");
  assert.equal(edit[0].accelerator, "CmdOrCtrl+Z");
  edit[0].click();
  edit[1].click();
  assert.deepEqual(sent, ["edit.undo", "edit.redo"]);
});

test("with Settings or About in front, Undo and Redo are the text field's own", () => {
  const sent = [];
  const edit = editMenu({ ...base, nativeEdit: true, send: (id) => sent.push(id) });
  assert.deepEqual(edit.slice(0, 2), [{ role: "undo" }, { role: "redo" }]);
  assert.deepEqual(sent, []);
});

test("File › Open Project… is the app's (Finder's picker), All Projects goes to the page", () => {
  const sent = [];
  let opened = 0;
  const file = buildMenu({ ...base, send: (id) => sent.push(id), openProject: () => opened++ }).find((m) => m.label === "File").submenu;
  const open = file.find((i) => i.label === "Open Project…");
  assert.equal(open.accelerator, "CmdOrCtrl+O");
  open.click();
  assert.equal(opened, 1);
  file.find((i) => i.label === "All Projects").click();
  assert.deepEqual(sent, ["file.projects"]);
});

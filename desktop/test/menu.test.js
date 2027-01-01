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

/** The items of a menu by label ("Timeline", "Camera 1" in its submenu too): enabled unless it says not. */
function on(o, menu, label) {
  const all = (items) => items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? all(i.submenu) : [])]);
  return all(buildMenu({ ...base, ...o }).find((m) => m.label === menu || m.role === menu).submenu).find((i) => i.label === label).enabled !== false;
}
const clipsState = { state: { projectId: "p1", screen: "clips", hasEdit: true, cameras: 3 } };

test("the list of clips has no timeline: only Add Clip and what works anywhere stay on", () => {
  const list = { ...clipsState, clips: "list" };
  for (const [menu, label] of [["Playback", "Play / Pause"], ["View", "Zoom In"], ["View", "Program"], ["Go", "Next Drop"], ["Go", "Next Cut"], ["Timeline", "Lock / Unlock"], ["Timeline", "Not a Drop"]])
    assert.equal(on(list, menu, label), false, label);
  for (const [menu, label] of [["Timeline", "Add Clip"], ["Go", "Cuts"], ["View", "Show Jobs"], ["File", "Export…"]]) assert.equal(on(list, menu, label), true, label);
});

test("with a clip open, nothing in the menu changes the full set or moves the clip by surprise", () => {
  const clip = { ...clipsState, clips: "clip" };
  for (const [menu, label] of [["Go", "Next Drop"], ["Go", "Previous Drop"], ["Timeline", "Split Song at Playhead"], ["Timeline", "Not a Drop"], ["Timeline", "Re-cut All"], ["Timeline", "Camera 1"], ["View", "Program"], ["Go", "Next Possible Drop"], ["Go", "Next Thing to Check"], ["Timeline", "Rename…"]])
    assert.equal(on(clip, menu, label), false, label);
  for (const [menu, label] of [["Playback", "Play / Pause"], ["View", "Zoom In"], ["Go", "Next Cut"], ["Timeline", "Lock / Unlock"]]) assert.equal(on(clip, menu, label), true, label);
});

test("the full set's steps keep them all", () => {
  const cuts = { state: { ...clipsState.state, screen: "cuts", selection: "cut" }, clips: null };
  for (const [menu, label] of [["Playback", "Play / Pause"], ["Go", "Next Drop"], ["Timeline", "Split Song at Playhead"], ["Timeline", "Camera 1"], ["Timeline", "Re-cut All"], ["Timeline", "Add Clip"], ["View", "Program"]])
    assert.equal(on(cuts, menu, label), true, label);
});

const cameraMenu = (state) => buildMenu({ ...base, state: { ...clipsState.state, screen: "cuts", ...state }, send: (id) => sent.push(id) }).find((m) => m.label === "Timeline").submenu.find((i) => i.label === "Camera").submenu;
const sent = [];

test("every camera is in Timeline › Camera by its name; the first nine show their key", () => {
  const names = Array.from({ length: 12 }, (_, i) => `GOPRO ${i + 1}`);
  const items = cameraMenu({ cameras: 12, cameraNames: names });
  assert.deepEqual(items.map((i) => i.label), names);
  assert.deepEqual(items.map((i) => i.accelerator), ["1", "2", "3", "4", "5", "6", "7", "8", "9", undefined, undefined, undefined]);
  assert.ok(items.every((i) => i.enabled && (i.registerAccelerator === false || !i.accelerator)));
  items[11].click();
  assert.deepEqual(sent, ["tl.camera12"]);
});

test("Timeline › Camera: two of the same name are both there, a page without names gives numbers, no camera is one grey line", () => {
  assert.deepEqual(cameraMenu({ cameras: 2, cameraNames: ["Phone", "Phone"] }).map((i) => i.label), ["Phone", "Phone"]);
  assert.deepEqual(cameraMenu({ cameras: 2 }).map((i) => i.label), ["Camera 1", "Camera 2"]);
  assert.deepEqual(cameraMenu({ cameras: 0, cameraNames: [] }).map((i) => [i.label, i.enabled]), [["Camera 1", false]]);
});

test("Timeline › Camera: a long name is cut in its middle, and an & is kept", () => {
  const [long, and] = cameraMenu({ cameras: 2, cameraNames: [`Left ${"x".repeat(110)} Right`, "Decks & DJ"] });
  assert.equal(long.label.length, 48);
  assert.match(long.label, /^Left x+…x+ Right$/);
  assert.equal(and.label, "Decks && DJ"); // the menu bar shows one
});

test("Show Tour lists the steps with a tour of their own: Export too, not the clips' list", () => {
  const tours = buildMenu({ ...base, ...clipsState }).find((m) => m.role === "help").submenu.find((i) => i.label === "Show Tour").submenu;
  assert.deepEqual(tours.map((i) => i.label), ["Import", "Sync", "Drops", "Cuts", "Motion", "Color", "Export"]);
});

test("a dialog open on the page greys what the page would do; Undo and the app's own items stay", () => {
  const o = { state: { ...clipsState.state, screen: "drops", dialog: true }, recent: [{ id: "p1", name: "Friday" }] };
  for (const [menu, label] of [["Go", "Next Drop"], ["Go", "Cuts"], ["View", "Zoom In"], ["Playback", "Play / Pause"], ["Timeline", "Split Song at Playhead"], ["File", "Export…"], ["File", "Open Project…"], ["File", "Friday"]])
    assert.equal(on(o, menu, label), false, label);
  assert.equal(on(o, "Edit", "Undo"), true);
  assert.equal(on(o, "help", "Show Logs"), true);
});

test("Open Recent goes through the app, which looks whether the project is still there", () => {
  const opened = [];
  const file = buildMenu({ ...base, recent: [{ id: "p1", name: "Friday" }], send: () => assert.fail("sent straight to the page"), openRecent: (p) => opened.push(p.id) }).find((m) => m.label === "File").submenu;
  file.find((i) => i.label === "Open Recent").submenu[0].click();
  assert.deepEqual(opened, ["p1"]);
});

test("on a Mac the menu bar takes a key the page let through: an item the page answers does nothing then, a click still acts", () => {
  const got = [];
  const menu = buildMenu({ ...base, state: { ...clipsState.state, screen: "cuts", selection: "cut" }, clips: null, send: (id) => got.push(id) });
  const find = (m, label) => menu.find((x) => x.label === m).submenu.find((i) => i.label === label);
  find("View", "Program").click({}, null, { triggeredByAccelerator: true }); // P typed in a text field
  find("Playback", "Back 1 Frame").click({}, null, { triggeredByAccelerator: true }); // ← in one
  assert.deepEqual(got, []);
  find("View", "Program").click({}, null, {});
  find("File", "Export…").click({}, null, { triggeredByAccelerator: true }); // ⌘E is the menu's own key
  assert.deepEqual(got, ["view.program", "file.export"]);
});

test("a whole event has three steps, plays and zooms on Sets, and has no songs or export of its own", () => {
  const menu = buildMenu({ ...base, state: { projectId: "e", event: true, screen: "sets" }, send() {} });
  const of = (label) => menu.find((m) => m.label === label).submenu;
  const named = (label, name) => of(label).find((i) => i.label === name);
  assert.deepEqual(of("Go").slice(0, 4).map((i) => [i.label, i.checked]), [["Import", false], ["Sync", false], ["Sets", true], [undefined, undefined]]);
  assert.equal(named("Go", "Sets").accelerator, "Alt+3");
  for (const [m, name] of [["File", "Export…"], ["File", "Re-run Music Analysis"], ["File", "Copy YouTube Chapters"]]) assert.equal(named(m, name).enabled, false, name);
  for (const [m, name] of [["Playback", "Play / Pause"], ["Playback", "Forward 1 Frame"], ["View", "Zoom In"], ["View", "Zoom to Fit"], ["File", "Add Camera"]]) assert.equal(named(m, name).enabled, true, name);
});

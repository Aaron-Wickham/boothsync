// node --test test/  (npm test): the shell's decisions (src/rules.js), no Electron needed
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { PICK, pageOf, clipsPage, exportsFolder, nearestThere, pickerOptions, sameOrigin, scratchRun, enginePlan, runningWork, quitQuestion, ENGINE_STOPPED, startFailure, allowPermission, windowBounds, menuTarget, releasesUrl } = require("../src/rules.js");

const APP = "http://127.0.0.1:8765";

test("a window shows only the app's own origin, not addresses that start like it", () => {
  assert.ok(sameOrigin("http://127.0.0.1:8765/", APP));
  assert.ok(sameOrigin("http://127.0.0.1:8765/p/abc/drops?x=1#y", APP));
  assert.equal(sameOrigin("http://127.0.0.1:8765.evil.com/", APP), false);
  assert.equal(sameOrigin("http://127.0.0.1:8765@evil.com/", APP), false);
  assert.equal(sameOrigin("http://127.0.0.1:87650/", APP), false);
  assert.equal(sameOrigin("https://127.0.0.1:8765/", APP), false);
  assert.equal(sameOrigin("http://localhost:8765/", APP), false);
  assert.equal(sameOrigin("file:///etc/passwd", APP), false);
  assert.equal(sameOrigin("javascript:alert(1)", APP), false);
  assert.equal(sameOrigin("not a url", APP), false);
  assert.equal(sameOrigin("http://127.0.0.1:8765/", null), false); // before the engine is up: nothing is the app's
  assert.equal(sameOrigin("file:///a", "file:///a"), false); // opaque origins never match
});

test("an engine on the usual port is used only when it takes this launch's key", () => {
  assert.equal(enginePlan({ healthy: true, probe: 200, free: false }), "adopt"); // BoothSync.command's: no key of its own
  assert.equal(enginePlan({ healthy: true, probe: 403, free: false }), "other"); // a leftover with another launch's key
  assert.equal(enginePlan({ healthy: true, probe: null, free: false }), "other"); // healthy, then silent
  assert.equal(enginePlan({ healthy: true, probe: 500, free: false }), "other");
  assert.equal(enginePlan({ healthy: false, probe: null, free: true }), "usual");
  assert.equal(enginePlan({ healthy: false, probe: null, free: false }), "other"); // something else has the port
});

test("a run on scratch settings keeps clear of the real app; a packaged app is one only with its own folder and port", () => {
  const env = { BOOTHSYNC_HOME: "/tmp/scratch", BOOTHSYNC_PORT: "8790" };
  assert.deepEqual(scratchRun(false, env), { home: "/tmp/scratch", userData: "/tmp/scratch/desktop", port: 8790, ui: null });
  assert.equal(scratchRun(false, { ...env, BOOTHSYNC_PORT: "8765" }).port, null); // the real app's: any free one instead
  assert.equal(scratchRun(false, { BOOTHSYNC_HOME: "/tmp/scratch" }).port, null);
  assert.equal(scratchRun(false, { BOOTHSYNC_HOME: "scratch" }), null);
  assert.equal(scratchRun(false, {}), null);
  assert.deepEqual(scratchRun(true, env), scratchRun(false, env)); // a build launched from a terminal to try it
  assert.equal(scratchRun(true, { BOOTHSYNC_HOME: "/tmp/scratch" }), null); // a real app with its data kept elsewhere
  assert.equal(scratchRun(true, { ...env, BOOTHSYNC_PORT: "8765" }), null);
  assert.equal(scratchRun(true, {}), null);
});

test("quitting asks only when work is queued or running, and names it", () => {
  assert.equal(quitQuestion([]), null);
  assert.match(quitQuestion(null).message, /may still be working/); // a busy engine that didn't answer
  assert.equal(quitQuestion([{ kind: "proxy", status: "done" }, { kind: "analyze", status: "failed" }, { kind: "sync", status: "cancelled" }]), null);
  assert.equal(quitQuestion([null]), null);

  // GET /api/jobs: every project's work under way, in one list (exports too)
  const projects = [
    { kind: "analyze", status: "running", project_id: "a", project_name: "Friday", title: "Music analysis" },
    { kind: "proxy", status: "queued", project_id: "a", project_name: "Friday", title: "Making a proxy: Cam 1" },
    { kind: "something-new", status: "running", project_id: "c", project_name: "", title: "" },
    { kind: "proxy", status: "running", project_id: "a", project_name: "Friday", title: "Making a proxy: Cam 2" },
    { kind: "export", status: "running", project_id: "b", project_name: "Saturday", title: "Exporting to Premiere" },
    { kind: "import", status: "done", project_id: "b", project_name: "Saturday" },
  ];
  assert.deepEqual(runningWork(projects), ["Friday: Music analysis, Making previews", "A project: Working", "Saturday: Exporting to Premiere"]);
  const q = quitQuestion(projects);
  assert.deepEqual(q.buttons, ["Keep working", "Quit anyway"]);
  assert.equal(q.defaultId, 0); // Return and Esc both keep working
  assert.equal(q.cancelId, 0);
  assert.match(q.detail, /Friday: Music analysis, Making previews/);
  assert.doesNotMatch(q.detail, /Exports wait/);
});

test("videos waiting in line don't hold up quitting; the one being saved does, and is said to start again", () => {
  const waiting = { kind: "render", status: "queued", export: "e2", project_id: "b", project_name: "Saturday", title: "Saving the video" };
  assert.equal(quitQuestion([waiting]), null);
  const q = quitQuestion([{ ...waiting, status: "running", export: "e1", project_id: "a", project_name: "Friday" }, waiting]);
  assert.match(q.detail, /^• Friday: Saving the video\n\n/);
  assert.match(q.detail, /Exports wait in Jobs, and start again from the beginning\.$/);
});

test("pages are refused everything but copying and full screen, and only the app's pages get those", () => {
  assert.ok(allowPermission("clipboard-sanitized-write", "http://127.0.0.1:8765/p/x/export", APP));
  assert.ok(allowPermission("fullscreen", "http://127.0.0.1:8765", APP));
  for (const p of ["media", "geolocation", "notifications", "clipboard-read", "openExternal", "midi", "hid", "serial", "usb", "display-capture", "fileSystem"]) {
    assert.equal(allowPermission(p, "http://127.0.0.1:8765/", APP), false, p);
  }
  assert.equal(allowPermission("clipboard-sanitized-write", "https://evil.example/", APP), false);
  assert.equal(allowPermission("clipboard-sanitized-write", "http://127.0.0.1:8765.evil.com/", APP), false);
  assert.equal(allowPermission("clipboard-sanitized-write", "http://127.0.0.1:8765/", null), false);
});

test("the window opens where it was left, when that is still on a screen", () => {
  const usual = { width: 1440, height: 900, minWidth: 1100, minHeight: 700 };
  const one = [{ x: 0, y: 25, width: 1728, height: 1050 }];
  assert.deepEqual(windowBounds(null, one, usual), { width: 1440, height: 900 });
  assert.deepEqual(windowBounds({ x: "a" }, one, usual), { width: 1440, height: 900 });
  assert.deepEqual(windowBounds({ x: 100, y: 80, width: 1300, height: 800 }, one, usual), { x: 100, y: 80, width: 1300, height: 800 });
  assert.deepEqual(windowBounds({ x: 100, y: 80, width: 400, height: 300 }, one, usual), { x: 100, y: 80, width: 1100, height: 700 }); // never under the smallest
  // left on a second screen that is gone: the usual size, centred
  assert.deepEqual(windowBounds({ x: 2000, y: 80, width: 1300, height: 800 }, one, usual), { width: 1440, height: 900 });
  assert.deepEqual(windowBounds({ x: 2000, y: 80, width: 1300, height: 800 }, [...one, { x: 1728, y: 0, width: 1920, height: 1080 }], usual), { x: 2000, y: 80, width: 1300, height: 800 });
  assert.deepEqual(windowBounds({ x: 100, y: 5000, width: 1300, height: 800 }, one, usual), { width: 1440, height: 900 });
  assert.deepEqual(windowBounds({ x: 100, y: 80, width: 1300, height: 800 }, [], usual), { width: 1440, height: 900 });
});

test("only https addresses in BoothSync's releases on GitHub count as releases", () => {
  assert.ok(releasesUrl("https://github.com/Aaron-Wickham/multicut-releases/releases/latest/download/latest.json"));
  assert.ok(releasesUrl("https://github.com/Aaron-Wickham/multicut-releases/releases/download/v0.1.60/BoothSync-0.1.60-arm64.dmg"));
  assert.ok(releasesUrl("https://github.com/aaron-wickham/multicut-releases/releases")); // GitHub ignores case
  assert.ok(releasesUrl("https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v0.2.0/BoothSync-0.2.0-arm64.dmg")); // the new name
  assert.equal(releasesUrl("https://github.com/Aaron-Wickham/boothsync-releases-evil/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com/Someone-Else/boothsync-releases/x.dmg"), false);
  assert.equal(releasesUrl("http://github.com/Aaron-Wickham/multicut-releases/releases/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com.evil.com/Aaron-Wickham/multicut-releases/x.dmg"), false);
  assert.equal(releasesUrl("https://evil.com/github.com/Aaron-Wickham/multicut-releases/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com@evil.com/Aaron-Wickham/multicut-releases/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com/Someone-Else/multicut-releases/releases/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com/Aaron-Wickham/multicut-releases-evil/x.dmg"), false);
  assert.equal(releasesUrl("https://github.com/Aaron-Wickham/multicut-releases/../../evil/x.dmg"), false); // the path is resolved first
  assert.equal(releasesUrl("https://github.com:8443/Aaron-Wickham/multicut-releases/x.dmg"), false);
  assert.equal(releasesUrl("file:///Applications/x.app"), false);
  assert.equal(releasesUrl(""), false);
  assert.equal(releasesUrl(undefined), false);
});

test("the shipped update feed is in the releases repo", () => {
  assert.ok(releasesUrl(require("../package.json").updateFeed));
});

test("the picker has a kind for a DJ history: one file of the formats the import reads", () => {
  const { PICK } = require("../src/rules.js");
  assert.deepEqual(Object.keys(PICK).sort(), ["audio", "colour", "files", "folder", "history", "image", "locate", "looks", "sounds", "tracks"]);
  assert.deepEqual(PICK.locate, { properties: ["openFile", "openDirectory", "multiSelections"], title: "Choose the files, or the folder they are in now" });
  assert.equal(PICK.history.title, "Choose your DJ history");
  assert.deepEqual(PICK.history.properties, ["openFile"]);
  assert.deepEqual(PICK.history.filters[0].extensions, ["xml", "txt", "csv", "nml", "cue"]);
});

test("a menu's dialog goes on the window in front; a screen's action goes to the main window", () => {
  const main = { name: "main", isDestroyed: () => false };
  const settings = { name: "settings", isDestroyed: () => false };
  const gone = { name: "closed", isDestroyed: () => true };

  // What's New, Check for Updates, Open Project's picker: on whichever window it was chosen from
  assert.equal(menuTarget("dialog", settings, main).target, settings);
  assert.equal(menuTarget("dialog", main, main).target, main);
  assert.equal(menuTarget("dialog", null, main).target, main); // nothing in front (another app is): the main window
  assert.equal(menuTarget("dialog", gone, main).target, main);
  assert.equal(menuTarget("dialog", null, null).target, null);
  assert.equal(menuTarget("dialog", settings, main).bringForward, false);

  // Play, Undo, Go › Drops: only the main window has the screens; it comes forward when it wasn't in front
  assert.deepEqual(menuTarget("page", main, main), { target: main, bringForward: false });
  assert.deepEqual(menuTarget("page", settings, main), { target: main, bringForward: true });
  assert.deepEqual(menuTarget("page", null, main), { target: main, bringForward: true });
  assert.deepEqual(menuTarget("page", settings, null), { target: null, bringForward: false });
  assert.deepEqual(menuTarget("page", settings, gone), { target: null, bringForward: false });
});

test("every picker says what to choose where a Mac sheet shows it: the message, not only the title", () => {
  for (const kind of Object.keys(PICK)) {
    const o = pickerOptions(kind);
    assert.ok(o.message, kind);
    assert.deepEqual(o.properties, PICK[kind].properties);
  }
  assert.equal(pickerOptions("folder", { title: "Open a project folder" }).message, "Open a project folder");
});

test("a restarted engine opens the screen that was open", () => {
  assert.equal(pageOf("http://127.0.0.1:8791/projects/ab12/import?x=1"), "/projects/ab12/import?x=1");
  for (const url of ["", "data:text/html,hi", "file:///x/start.html"]) assert.equal(pageOf(url), "/");
});

test("the Clips step is the list of clips or one of them, by the address", () => {
  assert.equal(clipsPage(`${APP}/p/p1/clips`), "list");
  assert.equal(clipsPage(`${APP}/p/p1/clips/?x=1`), "list");
  assert.equal(clipsPage(`${APP}/p/p1/clips/c1`), "clip");
  assert.equal(clipsPage(`${APP}/p/p1/cuts`), null);
  assert.equal(clipsPage(`${APP}/`), null);
  assert.equal(clipsPage(""), null);
});

test("Show Exports in Finder goes where the exports are saved: the project's choice, Settings', else its own folder", () => {
  const picked = { export_settings: { folder: "/Volumes/Gigs/Out" } };
  assert.deepEqual(exportsFolder("/p", picked, { export_folder: "/d" }), { path: "/Volumes/Gigs/Out", chosen: true });
  assert.deepEqual(exportsFolder("/p", { export_settings: { folder: null } }, { export_folder: "/d" }), { path: "/d", chosen: true });
  assert.deepEqual(exportsFolder("/p", { export_settings: {} }, { export_folder: null }), { path: "/p/exports", chosen: false });
  assert.deepEqual(exportsFolder("/p", null, null), { path: "/p/exports", chosen: false }); // the engine didn't answer
});

test("Show in Finder on a folder that isn't made yet shows the nearest one above it", () => {
  const there = new Set(["/", "/Users", "/Users/dj"]);
  assert.equal(nearestThere("/Users/dj", (p) => there.has(p)), "/Users/dj");
  assert.equal(nearestThere("/Users/dj/.boothsync/projects", (p) => there.has(p)), "/Users/dj");
  assert.equal(nearestThere("/Volumes/Gone/x", (p) => there.has(p)), "/");
  assert.equal(nearestThere("not/absolute", () => true), null);
  assert.equal(nearestThere(undefined, () => true), null);
});

test("What's New stays shorter than the screen, and says how many more there are", () => {
  const { whatsNewText } = require("../src/rules");
  assert.equal(whatsNewText(["One.", "Two."]), "• One.\n\n• Two.");
  const long = whatsNewText(Array.from({ length: 18 }, (_, i) => `Change ${i + 1}.`));
  assert.equal(long.split("\n\n").length, 9);
  assert.match(long, /• Change 8\.\n\n10 more under All Releases\.$/);
  assert.match(whatsNewText(Array.from({ length: 9 }, (_, i) => `Change ${i + 1}.`)), /• Change 9\.$/); // never "1 more"
});

test("an engine that ended by itself: exports are said to wait, as the question before quitting says", () => {
  const quit = quitQuestion([{ kind: "export", status: "running", export: true, title: "Saving" }]).detail;
  const line = "Exports wait in Jobs, and start again from the beginning.";
  assert.ok(quit.includes(line));
  assert.ok(ENGINE_STOPPED.detail.includes(line));
});

test("an engine that didn't start: plain words, a way back, and a new download only where there is one", () => {
  const small = startFailure(new Error("Traceback (most recent call last)"), { runtime: true });
  assert.doesNotMatch(small.detail, /Traceback/);
  assert.deepEqual(small.actions, ["retry", "repair", "logs", "quit"]);
  assert.equal(small.buttons.length, small.actions.length);
  const full = startFailure(Object.assign(new Error("BoothSync is already open."), { plain: true }));
  assert.match(full.detail, /already open/);
  assert.deepEqual(full.actions, ["retry", "logs", "quit"]);
});

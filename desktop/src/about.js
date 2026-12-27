// BoothSync › About BoothSync: a small window of BoothSync's own (src/about/), in place of Electron's
// standard panel. The version, whether the engine is running and on what, where projects are kept,
// and a way to updates, what's new, the licences and the logs. A local page with no Node in it: its
// preload (about/preload.js) reaches only the handlers below, and only from this window.
"use strict";
const { BrowserWindow, ipcMain, shell } = require("electron");
const path = require("node:path");

const PAGE = path.join(__dirname, "about");
let aboutWin = null;
let licencesWin = null;

/** The engine's row, from its /api/health (null: no answer). */
function engineLine(health) {
  if (!health || health.ok !== true) return "Not running";
  return health.analysis?.device === "mps" ? "Running · Apple GPU" : "Running · CPU";
}

/** A folder as the user knows it: the home folder as "~" ("" when there isn't one). */
function homeShort(p, home) {
  if (typeof p !== "string" || !p) return "";
  if (!home) return p;
  const h = home.replace(/\/+$/, "");
  if (p === h) return "~";
  return p.startsWith(h + "/") ? "~" + p.slice(h.length) : p;
}

/** A window for one of the pages here: fixed in place, Esc closes it, links to the web open in the browser. */
function pageWindow(opts, file) {
  const w = new BrowserWindow({
    backgroundColor: "#111113",
    show: false,
    useContentSize: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 14 },
    ...opts,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, ...opts.webPreferences },
  });
  w.setMenu(null);
  w.webContents.on("before-input-event", (e, input) => {
    if (input.type === "keyDown" && input.key === "Escape") {
      e.preventDefault();
      w.close();
    }
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file://") && decodeURI(new URL(url).pathname).startsWith(PAGE + path.sep)) return;
    e.preventDefault();
    if (/^https:/.test(url)) shell.openExternal(url);
  });
  w.once("ready-to-show", () => w.show());
  w.loadFile(path.join(PAGE, file));
  return w;
}

function openLicences() {
  if (licencesWin) return licencesWin.focus();
  licencesWin = pageWindow({ width: 560, height: 680, minWidth: 420, minHeight: 360, title: "Licenses" }, "licences.html");
  licencesWin.on("closed", () => {
    licencesWin = null;
  });
}

/**
 * Wire the window's handlers once, at launch.
 * @param {object} o
 * @param {() => Promise<object>} o.info  {version, engine, folder}
 * @param {(win: BrowserWindow) => void} o.checkUpdates
 * @param {(win: BrowserWindow) => void} o.whatsNew
 * @param {() => void} o.showLogs
 */
function setupAbout(o) {
  const mine = (e) => aboutWin && e.sender === aboutWin.webContents;
  ipcMain.handle("about:info", (e) => (mine(e) ? o.info() : null));
  ipcMain.handle("about:updates", (e) => mine(e) && o.checkUpdates(aboutWin));
  ipcMain.handle("about:whatsnew", (e) => mine(e) && o.whatsNew(aboutWin));
  ipcMain.handle("about:logs", (e) => mine(e) && o.showLogs());
  ipcMain.handle("about:licences", (e) => mine(e) && openLicences());
}

/** BoothSync › About BoothSync: one window; asked again, it comes to the front. */
function openAbout() {
  if (aboutWin) return aboutWin.focus();
  aboutWin = pageWindow({
    width: 520,
    height: 620,
    resizable: false,
    title: "About BoothSync",
    webPreferences: { preload: path.join(PAGE, "preload.js") },
  }, "about.html");
  aboutWin.on("closed", () => {
    aboutWin = null;
  });
}

module.exports = { setupAbout, openAbout, engineLine, homeShort };

// MultiCut's desktop app: starts the engine, opens the window on it, and gives the screens a few
// native features (preload.js). The screens are the same ones the browser shows (ui/dist).
"use strict";
const { app, BrowserWindow, dialog, ipcMain, Notification, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const { setupAbout, openAbout, engineLine, homeShort } = require("./about");
const { engineConfig } = require("./config");
const { Engine } = require("./engine");
const { buildMenu } = require("./menu");
const { checkForUpdates } = require("./updates");
const path = require("node:path");

const DEV = !app.isPackaged;
let win = null;
let settingsWin = null;
let engine = null;
let quitting = false;
let menuState = {};
let recent = [];

if (!app.requestSingleInstanceLock()) {
  app.quit(); // one MultiCut at a time: the second launch brings the first to the front
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(start);
}

const PICK = {
  files: { properties: ["openFile", "multiSelections"], title: "Add camera footage" },
  folder: { properties: ["openDirectory"], title: "Add camera folder" },
  audio: { properties: ["openFile"], title: "Choose master audio", filters: [{ name: "Audio", extensions: ["wav", "aif", "aiff", "flac", "mp3", "m4a"] }] },
  tracks: { properties: ["openFile", "openDirectory", "multiSelections"], title: "Choose the tracks you played (or their folder)" },
};

ipcMain.handle("app:version", () => app.getVersion());
ipcMain.handle("app:pick", async (e, kind) => {
  const opts = PICK[kind];
  if (!opts) return { paths: [] };
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), opts);
  return { paths: r.canceled ? [] : r.filePaths };
});
ipcMain.handle("app:notify", (_e, title, body) => {
  if (win && !win.isFocused() && Notification.isSupported()) new Notification({ title: String(title), body: String(body) }).show();
});
ipcMain.handle("app:reveal", (_e, p) => {
  if (typeof p === "string" && fs.existsSync(p)) shell.showItemInFolder(p);
});
ipcMain.handle("app:logs", () => shell.openPath(app.getPath("logs")));
ipcMain.handle("app:settings", () => openSettings());
setupAbout({
  info: async () => {
    const health = await api("/api/health");
    return { version: app.getVersion(), engine: engineLine(health), folder: homeShort(health?.default_project_dir, os.homedir()) };
  },
  checkUpdates: (parent) => void checkForUpdates(parent, { quiet: false }),
  whatsNew,
  showLogs: () => shell.openPath(app.getPath("logs")),
});
ipcMain.on("menu:state", (e, state) => {
  if (!win || e.sender !== win.webContents || typeof state !== "object" || !state) return;
  const projectChanged = state.projectId !== menuState.projectId;
  menuState = state;
  if (projectChanged) refreshRecent();
  rebuildMenu();
});

// ---- the menu bar -------------------------------------------------------------------------

let menuTimer = null;
function rebuildMenu() {
  if (menuTimer) return;
  menuTimer = setTimeout(() => {
    menuTimer = null;
    buildMenu({
      send: (id, arg) => win?.webContents.send("menu:action", id, arg),
      state: menuState,
      recent,
      openSettings,
      openAbout,
      showLogs: () => shell.openPath(app.getPath("logs")),
      reveal,
      whatsNew,
      checkUpdates: () => void checkForUpdates(win, { quiet: false }),
      dev: DEV,
    });
  }, 30);
}

/**
 * This launch's key: the engine is started with it and answers only requests that carry it (its
 * windows as a cookie, this process as a header), so no other program on the Mac can drive it.
 */
const TOKEN = crypto.randomBytes(32).toString("hex");

/** The key as a cookie for the engine's pages, before a window loads them (gone when MultiCut quits). */
function keyFor(origin) {
  return session.defaultSession.cookies
    .set({ url: origin, name: "multicut_token", value: TOKEN, httpOnly: true, sameSite: "strict" })
    .catch(() => {});
}

function api(pathname) {
  return new Promise((resolve) => {
    if (!engine?.port) return resolve(null);
    http.get({ host: "127.0.0.1", port: engine.port, path: pathname, timeout: 3000, headers: { "x-multicut-token": TOKEN } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    }).on("error", () => resolve(null));
  });
}

/** Open Recent: the projects, newest first (the engine's list). */
async function refreshRecent() {
  const list = await api("/api/projects");
  if (!Array.isArray(list)) return;
  recent = list
    .slice()
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 10)
    .map((p) => ({ id: p.id, name: p.name, folder: p.folder }));
  rebuildMenu();
}

async function reveal(what) {
  if (!menuState.projectId) return;
  if (!recent.some((p) => p.id === menuState.projectId)) await refreshRecent();
  const p = recent.find((x) => x.id === menuState.projectId);
  if (!p?.folder) return;
  const target = what === "exports" ? path.join(p.folder, "exports") : p.folder;
  if (what === "exports" && fs.existsSync(target)) shell.openPath(target);
  else shell.showItemInFolder(p.folder);
}

const RELEASES_PAGE = "https://github.com/Aaron-Wickham/multicut-releases/releases";

/** This version's notes: the same ones as its release on GitHub (the auto-release writes whatsnew.json into each build). */
async function whatsNew(parent = win) {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "whatsnew.json"), "utf8"));
  const { response } = await dialog.showMessageBox(parent ?? undefined, {
    message: `What's new in MultiCut ${app.getVersion()}`,
    detail: w.items.map((x) => `• ${x}`).join("\n\n"),
    buttons: ["OK", "All Releases"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) shell.openExternal(RELEASES_PAGE);
}

function openSettings() {
  if (settingsWin) return settingsWin.focus();
  if (!engine?.port) return;
  settingsWin = new BrowserWindow({
    width: 680,
    height: 760,
    minWidth: 560,
    title: "Settings",
    parent: undefined,
    backgroundColor: "#000000",
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  guard(settingsWin, `http://127.0.0.1:${engine.port}`);
  settingsWin.once("ready-to-show", () => settingsWin.show());
  const settingsOrigin = `http://127.0.0.1:${engine.port}`;
  keyFor(settingsOrigin).then(() => settingsWin?.loadURL(`${settingsOrigin}/settings`));
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
}

/** Only MultiCut's own pages in a window; any other link opens in the user's browser. */
function guard(w, origin) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
}

async function start() {
  engine = new Engine({ ...engineConfig(), token: TOKEN }, onEngineExit);
  let port;
  try {
    port = await engine.start();
  } catch (err) {
    dialog.showErrorBox("MultiCut couldn't start", String(err.message || err));
    app.quit();
    return;
  }
  createWindow(port);
  // a newer MultiCut? asked once the window is up, quietly (nothing is said when there isn't one)
  setTimeout(() => void checkForUpdates(win, { quiet: true }), 5000);
}

function createWindow(port) {
  const origin = `http://127.0.0.1:${port}`;
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: "#000000",
    title: "MultiCut",
    show: false,
    // MultiCut's own top bar is the title bar: the window buttons sit in it (html.is-app styles)
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 13 },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  guard(win, origin);
  win.once("ready-to-show", () => win.show());
  // full screen hides the window buttons: the top bar takes its room back
  const full = (on) => win?.webContents.executeJavaScript(`document.documentElement.classList.toggle("is-fullscreen", ${on})`).catch(() => {});
  win.on("enter-full-screen", () => full(true));
  win.on("leave-full-screen", () => full(false));
  rebuildMenu();
  keyFor(origin).then(() => {
    refreshRecent();
    win?.loadURL(origin + "/");
  });
  win.on("closed", () => {
    win = null;
  });
}

function onEngineExit(code, signal) {
  if (quitting) return;
  const choice = dialog.showMessageBoxSync({
    type: "error",
    message: "MultiCut's engine stopped",
    detail: `It exited (${signal || code}). Your projects are saved.\n\n${engine.tail(8)}`,
    buttons: ["Restart", "Quit"],
    defaultId: 0,
  });
  if (choice === 1) return app.quit();
  engine.start().then((port) => {
    if (win) keyFor(`http://127.0.0.1:${port}`).then(() => win?.loadURL(`http://127.0.0.1:${port}/`));
    else createWindow(port);
  }, (err) => {
    dialog.showErrorBox("MultiCut couldn't restart", String(err.message || err));
    app.quit();
  });
}

app.on("window-all-closed", () => app.quit()); // one window: closing it quits, the engine with it
app.on("before-quit", (e) => {
  if (quitting || !engine || engine.shared) return;
  quitting = true;
  e.preventDefault();
  engine.stop().finally(() => app.quit());
});

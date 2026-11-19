// MultiCut's desktop app: starts the engine, opens the window on it, and gives the screens a few
// native features (preload.js). The screens are the same ones the browser shows (ui/dist).
"use strict";
const { app, BrowserWindow, dialog, ipcMain, Notification, shell } = require("electron");
const { engineConfig } = require("./config");
const { Engine } = require("./engine");
const { buildMenu } = require("./menu");
const path = require("node:path");

const DEV = !app.isPackaged;
let win = null;
let engine = null;
let quitting = false;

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

async function start() {
  engine = new Engine(engineConfig(), onEngineExit);
  let port;
  try {
    port = await engine.start();
  } catch (err) {
    dialog.showErrorBox("MultiCut couldn't start", String(err.message || err));
    app.quit();
    return;
  }
  createWindow(port);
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
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  // only MultiCut's own pages in the window; any other link opens in the user's browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  win.once("ready-to-show", () => win.show());
  buildMenu(win, { logsDir: app.getPath("logs"), dev: DEV });
  win.loadURL(origin + "/");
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
    if (win) win.loadURL(`http://127.0.0.1:${port}/`);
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

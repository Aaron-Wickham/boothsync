// BoothSync's desktop app: starts the engine, opens the window on it, and gives the screens a few
// native features (preload.js). The screens are the same ones the browser shows (ui/dist).
"use strict";
const { app, BrowserWindow, dialog, ipcMain, net, Notification, screen, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const { setupAbout, openAbout, engineLine, homeShort } = require("./about");
const { engineConfig } = require("./config");
const { Engine } = require("./engine");
const { buildMenu } = require("./menu");
const { openProject, openRecent, recentOf } = require("./openproject");
const { describeFailure, ensureRuntime, forget, progressText, pruneOld } = require("./runtime");
const { ENGINE_STOPPED, PICK, allowPermission, clipsPage, exportsFolder, menuTarget, nearestThere, pageOf, pickerOptions, quitQuestion, sameOrigin, scratchRun, startFailure, whatsNewText, windowBounds } = require("./rules");
const { checkForUpdates } = require("./updates");
const { carryOver } = require("./carryover");
const { watchWindow } = require("./crash");
const { updating } = require("./updating");
const { watchEngine } = require("./watchdog");
const path = require("node:path");

const scratch = scratchRun(app.isPackaged, process.env);
if (scratch) {
  // before the single-instance lock, which lives in userData: the real app stays open beside this one
  fs.mkdirSync(scratch.userData, { recursive: true });
  app.setPath("userData", scratch.userData);
  app.setAppLogsPath(path.join(scratch.userData, "logs"));
} else carryOver(app.getPath("appData")); // MultiCut's settings, the first time BoothSync opens: before anything writes them

const DEV = !app.isPackaged;

/** A scratch run says so, so it is never taken for the real app: in the window's title and small at the top of its page. */
function markScratch(w) {
  if (!scratch) return;
  w.on("page-title-updated", (e, title) => {
    e.preventDefault();
    w.setTitle(`Scratch copy · ${title}`);
  });
  w.webContents.on("dom-ready", () => {
    void w.webContents.insertCSS('body::after{content:"Scratch copy";position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:9999;pointer-events:none;font:10px/12px system-ui;color:#fff;background:#444;padding:0 6px;border-radius:0 0 4px 4px}').catch(() => {});
  });
}
let win = null;
let settingsWin = null;
let splash = null; // "Starting BoothSync…", until the main window has something to show
let engine = null;
let appOrigin = null; // the engine's pages, this launch: the only ones a window shows or the handlers answer
let quitting = false; // the app is on its way out: the engine stopping is expected
let allowQuit = false; // nothing is running, or the user said to quit anyway
let asking = false;
let engineWatch = null; // is the engine still answering (watchdog.js)
let askingFrozen = null; // the question about one that isn't: put away when it answers again
let stopped = false; // the engine is down (or was never ours): the app may go
let menuState = {};
let recent = [];
let folders = new Map(); // every project's folder by id (Open Recent keeps only the newest ten)

if (!app.requestSingleInstanceLock()) {
  app.quit(); // one BoothSync at a time: the second launch brings the first to the front
} else {
  app.on("second-instance", front);
  app.on("activate", front); // a click on the Dock icon
  app.whenReady().then(start);
}

/** Only BoothSync's own windows, showing the engine's pages, are answered. */
function trusted(e) {
  const from = BrowserWindow.fromWebContents(e.sender);
  if (!from || (from !== win && from !== settingsWin)) return false;
  return sameOrigin(e.senderFrame?.url ?? "", appOrigin);
}

ipcMain.handle("app:version", (e) => (trusted(e) ? app.getVersion() : null));
ipcMain.handle("app:pick", async (e, kind) => {
  if (!Object.hasOwn(PICK, kind) || !trusted(e)) return { paths: [] };
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), pickerOptions(kind));
  return { paths: r.canceled ? [] : r.filePaths };
});
ipcMain.handle("app:notify", (e, title, body) => {
  if (!trusted(e)) return;
  if (win && !win.isFocused() && Notification.isSupported()) new Notification({ title: String(title).slice(0, 200), body: String(body).slice(0, 500) }).show();
});
ipcMain.handle("app:reveal", (e, p) => {
  if (!trusted(e)) return;
  const there = nearestThere(p, fs.existsSync);
  if (there) shell.showItemInFolder(there);
});
ipcMain.handle("app:logs", (e) => (trusted(e) ? shell.openPath(app.getPath("logs")) : null));
ipcMain.handle("app:settings", (e) => {
  if (trusted(e)) openSettings();
});
setupAbout({
  info: async () => {
    const health = await api("/api/health");
    return { version: app.getVersion(), engine: engineLine(health), folder: homeShort(health?.default_project_dir, os.homedir()) };
  },
  checkUpdates: (parent) => void checkForUpdates(parent, { quiet: false }),
  whatsNew,
  showLogs: () => shell.openPath(app.getPath("logs")),
});
ipcMain.on("starting:quit", (e) => {
  if (splash && e.sender === splash.webContents) app.quit(); // what was downloaded is kept for the next launch
});
ipcMain.on("menu:state", (e, state) => {
  if (!win || e.sender !== win.webContents || !trusted(e) || typeof state !== "object" || !state) return;
  // another project, this one renamed, or the list on All Projects changed (one removed): Open Recent follows
  const projectChanged = ["projectId", "projectName", "projects"].some((k) => state[k] !== menuState[k]);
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
    const focused = BrowserWindow.getFocusedWindow();
    buildMenu({
      // the screens' actions are the main window's: chosen from Settings or About, it comes forward to do them
      send: sendToPage,
      // Settings or About in front: Undo and Redo are the text field's own, not the edit's
      nativeEdit: !!focused && focused !== win,
      state: menuState,
      clips: win && !win.isDestroyed() ? clipsPage(win.webContents.getURL()) : null,
      recent,
      openSettings,
      openAbout,
      showLogs: () => shell.openPath(app.getPath("logs")),
      reveal,
      openProject: openProjectFolder,
      openRecent: openRecentProject,
      // a dialog sits on the window it was chosen from (Settings, About or the main one)
      whatsNew: () => whatsNew(inFront()),
      checkUpdates: () => void checkForUpdates(inFront(), { quiet: false }),
      dev: DEV,
    });
  }, 30);
}

/** The window a menu's dialog goes on: the one in front, else the main window (src/rules.js menuTarget). */
function inFront() {
  return menuTarget("dialog", BrowserWindow.getFocusedWindow(), win).target ?? undefined;
}

/** A screen's action from the menu bar: always the main window's, brought forward when another was in front. */
function sendToPage(id, arg) {
  const { target, bringForward } = menuTarget("page", BrowserWindow.getFocusedWindow(), win);
  if (!target) return;
  if (bringForward) front();
  target.webContents.send("menu:action", id, arg);
}

/**
 * This launch's key: the engine is started with it and answers only requests that carry it (its
 * windows as a cookie, this process as a header), so no other program on the Mac can drive it.
 */
const TOKEN = crypto.randomBytes(32).toString("hex");

/** The key as a cookie for the engine's pages, before a window loads them (gone when BoothSync quits). */
function keyFor(origin) {
  return session.defaultSession.cookies
    .set({ url: origin, name: "boothsync_token", value: TOKEN, httpOnly: true, sameSite: "strict" })
    .catch(() => {});
}

/** The engine's JSON answer to a GET, or null: no engine, an error, not JSON, or nothing within `timeoutMs`. */
function api(pathname, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!engine?.port) return resolve(null);
    const req = http.get({ host: "127.0.0.1", port: engine.port, path: pathname, timeout: timeoutMs, headers: { "x-boothsync-token": TOKEN } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("error", () => resolve(null));
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy(); // "timeout" only says it went quiet: end it, or the answer never comes
      resolve(null);
    });
  });
}

/** The engine's answer to a POST with a JSON body: {status, body} (body null when it isn't JSON), or null when it doesn't answer. */
function apiPost(pathname, payload, timeoutMs = 10000) {
  return new Promise((resolve) => {
    if (!engine?.port) return resolve(null);
    const data = JSON.stringify(payload);
    const req = http.request({
      host: "127.0.0.1", port: engine.port, path: pathname, method: "POST", timeout: timeoutMs,
      headers: { "x-boothsync-token": TOKEN, "content-type": "application/json", "content-length": Buffer.byteLength(data) },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (body += c));
      res.on("error", () => resolve(null));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.end(data);
  });
}

/** Work under way in every project (GET /api/jobs: jobs and exports), for the question before quitting (null when the engine doesn't answer). */
async function activeJobs() {
  const jobs = await api("/api/jobs", 3000);
  return Array.isArray(jobs) ? jobs : null;
}

/** File › Open Project…: Finder's folder picker, the engine opens it, the window goes to it (src/openproject.js). */
async function openProjectFolder() {
  if (!win || !engine?.ready) return;
  const parent = inFront(); // the picker sits on the window it was chosen from; the project opens in the main one
  const id = await openProject({
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(parent, pickerOptions("folder", { title: "Open a project folder", buttonLabel: "Open" }));
      return r.canceled ? null : r.filePaths[0] || null;
    },
    post: apiPost,
    get: (p) => api(p),
    send: (id, arg) => {
      if (!win) return;
      front();
      win.webContents.send("menu:action", id, arg);
    },
    showError: (message, detail) => void dialog.showMessageBox(parent?.isDestroyed?.() ? win : parent, { type: "warning", message, detail, buttons: ["OK"] }),
  });
  if (id) refreshRecent();
}

/** File › Open Recent: the project, or what became of it; one that is gone leaves the menu. */
async function openRecentProject(project) {
  const parent = inFront();
  const list = await openRecent({
    project,
    get: (p) => api(p),
    send: sendToPage,
    showError: (message, detail) => void dialog.showMessageBox(parent?.isDestroyed?.() ? win : parent, { type: "warning", message, detail, buttons: ["OK"] }),
  });
  if (list) setRecent(list);
}

function setRecent(list) {
  folders = new Map(list.map((p) => [p.id, p.folder]));
  recent = recentOf(list);
  rebuildMenu();
}

/** Open Recent: the projects, newest first (the engine's list). */
async function refreshRecent() {
  // the first answer after a launch reads every project's analysis and edit: seconds, on a busy Mac
  const list = await api("/api/projects", 60_000);
  if (Array.isArray(list)) setRecent(list);
}

async function reveal(what) {
  const id = menuState.projectId;
  if (!id) return;
  if (!folders.has(id)) await refreshRecent();
  const folder = folders.get(id);
  if (!folder) return;
  if (what !== "exports") return shell.showItemInFolder(folder);
  const [project, defaults] = await Promise.all([api(`/api/projects/${id}`), api("/api/defaults")]);
  const target = exportsFolder(folder, project, defaults);
  if (fs.existsSync(target.path)) return void shell.openPath(target.path);
  if (!target.chosen) return shell.showItemInFolder(folder); // nothing exported yet
  void dialog.showMessageBox(inFront(), {
    type: "warning",
    message: "The folder your exports are saved in isn't there",
    detail: `${homeShort(target.path, os.homedir())}\n\nConnect its drive, or change where it saves in Export.`,
    buttons: ["OK"],
  });
}

const RELEASES_PAGE = "https://github.com/Aaron-Wickham/boothsync-releases/releases";

/** This version's notes: the same ones as its release on GitHub (the auto-release writes whatsnew.json into each build). */
async function whatsNew(parent = win) {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "whatsnew.json"), "utf8"));
  const { response } = await dialog.showMessageBox(parent ?? undefined, {
    message: `What's new in BoothSync ${app.getVersion()}`,
    detail: whatsNewText(w.items),
    buttons: ["OK", "All Releases"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) shell.openExternal(RELEASES_PAGE);
}

function openSettings() {
  if (settingsWin) return settingsWin.focus();
  if (!engine?.ready || !appOrigin) return;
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
  guard(settingsWin);
  watch(settingsWin, { label: "Close", run: () => settingsWin?.close() });
  markScratch(settingsWin);
  settingsWin.once("ready-to-show", () => settingsWin?.show());
  const settingsOrigin = appOrigin;
  keyFor(settingsOrigin).then(() => settingsWin?.loadURL(`${settingsOrigin}/settings`));
  settingsWin.on("closed", () => {
    settingsWin = null;
  });
}

/** A page that dies, freezes or doesn't load says so (crash.js); an engine that is away has its own message. */
function watch(w, leave) {
  watchWindow(w, { dialog, origin: () => appOrigin, busy: () => quitting || !engine?.ready, leave });
}

/** Only BoothSync's own pages in a window; any other link opens in the user's browser. */
function guard(w) {
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  w.webContents.on("will-navigate", (e, url) => {
    if (sameOrigin(url, appOrigin)) return;
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
}

/** Pages get nothing from the Mac they don't need: no camera, microphone, location, notifications of their own. */
function lockDownSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, done, details) => done(allowPermission(permission, details?.requestingUrl || wc?.getURL() || "", appOrigin)));
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allowPermission(permission, requestingOrigin, appOrigin));
}

// ---- the window: where it was left ---------------------------------------------------------

const USUAL = { width: 1440, height: 900, minWidth: 1100, minHeight: 700 };
const boundsFile = () => path.join(app.getPath("userData"), "window.json");

function savedBounds() {
  try {
    return JSON.parse(fs.readFileSync(boundsFile(), "utf8"));
  } catch {
    return null;
  }
}

let boundsTimer = null;
function saveBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = null;
  if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
  fs.writeFile(boundsFile(), JSON.stringify(win.getNormalBounds()), () => {}); // a convenience: a failed save is the usual size next time
}
function saveBoundsSoon() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(saveBounds, 500);
}

/** Bring BoothSync's window forward (a second launch, the Dock icon), opening it again if it is gone. */
function front() {
  if (quitting) return;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } else if (splash) {
    splash.focus();
  } else if (engine?.ready && engine.port) {
    createWindow(engine.port);
  }
}

// ---- starting ------------------------------------------------------------------------------

/** Something on screen at once: the engine takes a few seconds, the first time a minute or more. */
function showSplash() {
  splash = new BrowserWindow({
    width: 360,
    height: 300,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    title: "BoothSync",
    backgroundColor: "#111113",
    show: false,
    webPreferences: { preload: path.join(__dirname, "about", "starting-preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  const w = splash;
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.once("ready-to-show", () => w.isDestroyed() || w.show());
  w.on("closed", () => {
    if (splash === w) splash = null;
  });
  w.loadFile(path.join(__dirname, "about", "starting.html"));
}

/** What the starting window says (its bar: a fraction, or null for the moving one; `cancel`: with a Cancel button). */
function splashStatus(text, fraction = null, cancel = false) {
  if (splash && !splash.isDestroyed()) splash.webContents.send("starting:status", { text, fraction, cancel });
}

/**
 * The small installer's engine (engine.json mode "runtime"): the runtime pack in
 * ~/Library/Application Support/BoothSync/runtime/<key>/, downloaded first when it isn't there (once, and
 * again only when an update changed the engine). A failure says why, plainly, with Try Again. Returns the
 * pack's folder, or null when the user chose Quit.
 */
async function runtimeReady(manifest) {
  const root = path.join(app.getPath("userData"), "runtime");
  let last = 0;
  for (;;) {
    try {
      const dir = await ensureRuntime(manifest, {
        root,
        fetchImpl: (url, opts) => net.fetch(url, opts),
        onProgress: (p) => {
          const now = Date.now();
          if (p.phase === "download" && now - last < 200) return; // the window needs ~5 updates a second, not one per chunk
          last = now;
          const { text, fraction } = progressText(p);
          splashStatus(text, fraction, p.phase === "download");
        },
      });
      pruneOld(root, manifest.key); // the engine an older version ran on
      splashStatus("Starting BoothSync…");
      return dir;
    } catch (err) {
      if (quitting) return null;
      splashStatus("BoothSync couldn't get its engine.");
      const { response } = await dialog.showMessageBox(splash && !splash.isDestroyed() ? splash : undefined, {
        type: "warning",
        message: "BoothSync couldn't download its engine",
        detail: describeFailure(err, manifest),
        buttons: ["Try Again", "Quit"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response !== 0) return null;
      splashStatus("Starting BoothSync…");
    }
  }
}

function closeSplash() {
  const w = splash;
  splash = null;
  if (w && !w.isDestroyed()) w.destroy();
}

async function start() {
  lockDownSession();
  rebuildMenu();
  showSplash();
  const cfg = { ...engineConfig(), token: TOKEN };
  if (cfg.mode === "repo" && app.isPackaged && updating(cfg.repo)) return openOnceUpdated(cfg.repo);
  if (cfg.mode === "runtime") {
    cfg.runtimeDir = await runtimeReady(cfg.runtime);
    if (quitting) return;
    if (!cfg.runtimeDir) return leave();
  }
  engine = new Engine(cfg, onEngineExit);
  const port = await startEngine();
  if (port === null) return;
  createWindow(port);
  watchForFreeze();
  // a newer BoothSync? asked once the window is up, then a few times a day while it stays open, quietly (nothing is said when there isn't one)
  const look = () => !quitting && void checkForUpdates(win, { quiet: true });
  setTimeout(look, 5000);
  setInterval(look, 6 * 60 * 60 * 1000).unref();
}

/** Quit with no engine to stop. */
function leave() {
  quitting = true;
  allowQuit = true;
  stopped = true;
  closeSplash();
  app.quit();
}

/** This Mac's own copy is being updated: wait for that, then open again as the new version (updating.js). */
async function openOnceUpdated(repo) {
  while (updating(repo)) {
    splashStatus("Updating BoothSync…"); // each time: the window may still be loading the first
    await new Promise((r) => setTimeout(r, 1000));
    if (quitting) return;
  }
  app.relaunch();
  leave();
}

/** Start the engine, asking what to do each time it doesn't come up. Its port, or null when the app is quitting. */
async function startEngine() {
  for (;;) {
    const slow = setTimeout(() => splashStatus("Still starting. The first time can take a few minutes."), 20_000);
    try {
      const port = await engine.start();
      if (quitting) return null;
      stopped = engine.shared; // BoothSync.command's engine: not ours to stop, and its work goes on
      return port;
    } catch (err) {
      clearTimeout(slow);
      if (quitting || err.stopped) return null; // quit while it was starting: nothing to report
      if (!(await afterFailedStart(err))) return null;
    } finally {
      clearTimeout(slow);
    }
  }
}

/** The question after a start that failed: true to try again, false when the app is quitting. */
async function afterFailedStart(err) {
  const { cfg } = engine;
  const { actions, ...question } = startFailure(err, { runtime: cfg.mode === "runtime" });
  for (;;) {
    const parent = [splash, win].find((w) => w && !w.isDestroyed());
    const { response } = await dialog.showMessageBox(parent, { type: "warning", ...question, defaultId: 0, cancelId: actions.length - 1 });
    if (quitting) return false;
    if (actions[response] === "logs") {
      shell.openPath(app.getPath("logs"));
      continue;
    }
    if (actions[response] === "repair") {
      if (!splash) showSplash();
      forget(path.join(app.getPath("userData"), "runtime"), cfg.runtime.key);
      cfg.runtimeDir = await runtimeReady(cfg.runtime);
      if (quitting) return false;
    }
    if (actions[response] === "quit" || (cfg.mode === "runtime" && !cfg.runtimeDir)) {
      leave();
      return false;
    }
    splashStatus("Starting BoothSync…");
    return true;
  }
}

function createWindow(port) {
  const origin = `http://127.0.0.1:${port}`;
  appOrigin = origin;
  win = new BrowserWindow({
    ...windowBounds(savedBounds(), screen.getAllDisplays().map((d) => d.workArea), USUAL),
    minWidth: USUAL.minWidth,
    minHeight: USUAL.minHeight,
    backgroundColor: "#000000",
    title: "BoothSync",
    show: false,
    // BoothSync's own top bar is the title bar: the window buttons sit in it (html.is-app styles)
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const w = win;
  guard(w);
  watch(w, { label: "Quit", run: () => void requestQuit() });
  markScratch(w);
  w.once("ready-to-show", () => {
    if (w.isDestroyed()) return;
    w.show();
    closeSplash();
  });
  // full screen hides the window buttons: the top bar takes its room back
  const full = (on) => win?.webContents.executeJavaScript(`document.documentElement.classList.toggle("is-fullscreen", ${on})`).catch(() => {});
  w.on("enter-full-screen", () => full(true));
  w.on("leave-full-screen", () => full(false));
  w.webContents.on("did-navigate-in-page", rebuildMenu); // a clip opened or closed: the same step, other menu items
  w.on("resize", saveBoundsSoon);
  w.on("move", saveBoundsSoon);
  rebuildMenu();
  keyFor(origin).then(() => {
    refreshRecent();
    if (!w.isDestroyed()) w.loadURL(origin + "/");
  });
  // the one window: closing it quits, so it asks the same question first
  w.on("close", (e) => {
    saveBounds();
    if (stopped || allowQuit) return;
    e.preventDefault();
    void requestQuit();
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  if (scratch) sayOpened(w, origin);
}

/** A scratch run leaves a note once its first screen is drawn: how scripts/smoke-app.sh knows the packed app opens. */
function sayOpened(w, origin) {
  const look = setInterval(async () => {
    if (w.isDestroyed()) return clearInterval(look);
    if (!sameOrigin(w.webContents.getURL(), origin)) return;
    const drawn = await w.webContents.executeJavaScript('(document.getElementById("root")?.childElementCount ?? 0) > 0').catch(() => false);
    if (!drawn) return;
    clearInterval(look);
    fs.writeFile(path.join(scratch.userData, "opened"), `${app.getVersion()}\n`, () => {});
  }, 500);
}

function onEngineExit(code, signal) {
  if (quitting) return;
  askingFrozen?.abort();
  // plain words; what the engine printed is in the logs
  let choice;
  do {
    choice = dialog.showMessageBoxSync({
      type: "error",
      ...ENGINE_STOPPED,
      buttons: ["Restart", "Quit", "Show Logs"],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 2) shell.openPath(app.getPath("logs"));
  } while (choice === 2);
  if (choice === 1) {
    allowQuit = true; // nothing is running any more
    stopped = true;
    return app.quit();
  }
  void restartEngine();
}

/** A new engine, and the window back on the screen that was open. */
async function restartEngine() {
  const at = win ? pageOf(win.webContents.getURL()) : "/";
  const port = await startEngine();
  if (port === null) return;
  closeSplash(); // there when its engine was downloaded again
  const origin = `http://127.0.0.1:${port}`;
  if (origin !== appOrigin) settingsWin?.close(); // its pages were the old engine's
  if (win) {
    appOrigin = origin;
    keyFor(origin).then(() => win?.loadURL(origin + at));
  } else createWindow(port);
}

/** An engine that is there but stops answering says nothing by itself: ask whether to wait or restart it. */
function watchForFreeze() {
  engineWatch = watchEngine({
    answers: async () => quitting || !engine.ready || (await api("/api/health", 4000)) !== null,
    onFrozen: async () => {
      askingFrozen = new AbortController();
      const { signal } = askingFrozen;
      const shared = engine.shared; // BoothSync.command's: not ours to restart
      const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, {
        type: "warning",
        message: "BoothSync isn't answering",
        detail: `Your projects are saved.${shared ? " It is running from BoothSync.command: if this lasts, restart it there." : " Restarting it stops what it is working on."}`,
        buttons: shared ? ["Wait"] : ["Wait", "Restart"],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      if (response !== 1 || signal.aborted || quitting) return;
      await engine.stop(1000);
      if (!quitting) await restartEngine();
    },
    onBack: () => askingFrozen?.abort(),
  });
}

// ---- quitting ------------------------------------------------------------------------------

/**
 * Quit, asking first when work is running (import, proxies, sync, analysis…): quitting stops the engine
 * and its ffmpeg with it. Closing the main window comes here too.
 */
async function requestQuit() {
  if (asking) return;
  asking = true;
  askingFrozen?.abort(); // two questions on one window wait for each other
  let answering = true; // an engine that doesn't answer isn't waited for
  try {
    if (!allowQuit) {
      const asks = engine?.ready && !engine.shared;
      const jobs = asks && !engineWatch?.frozen ? await activeJobs() : null;
      answering = !asks || jobs !== null;
      const question = asks ? quitQuestion(jobs) : null;
      if (question) {
        if (win && !win.isDestroyed()) {
          if (win.isMinimized()) win.restore();
          win.show();
        }
        const { response } = await dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, question);
        if (response !== 1) return; // Keep working
      }
      allowQuit = true;
    }
    quitting = true;
    for (const w of BrowserWindow.getAllWindows()) w.hide(); // at once: the engine takes a moment to stop
    if (engine && !engine.shared) await engine.stop(answering ? 5000 : 1000);
    stopped = true;
    app.quit();
  } finally {
    asking = false;
  }
}

app.on("browser-window-focus", () => rebuildMenu()); // Undo and Redo follow the window in front
app.on("window-all-closed", () => app.quit()); // one window: closing it quits, the engine with it
app.on("before-quit", (e) => {
  if (stopped) {
    quitting = true;
    return;
  }
  e.preventDefault();
  void requestQuit();
});
process.on("exit", () => engine?.killNow()); // going down some other way: never leave the engine or its ffmpeg behind

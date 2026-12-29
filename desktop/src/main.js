// BoothSync's desktop app: starts the engine, opens the window on it, and gives the screens a few
// native features (preload.js). The screens are the same ones the browser shows (ui/dist). What it decides is
// in the files beside this one, each with its own tests; here they are put together (test/main.test.js).
"use strict";
const { app, BrowserWindow, dialog, ipcMain, net, Notification, screen, session, shell } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { setupAbout, openAbout, engineLine, homeShort } = require("./about");
const { carryOver } = require("./carryover");
const { engineConfig } = require("./config");
const { watchWindow } = require("./crash");
const { Engine } = require("./engine");
const { engineApi } = require("./engineapi");
const { askStopped, frozenQuestion } = require("./enginedown");
const { guard, lockDown } = require("./guard");
const { buildMenu } = require("./menu");
const { openProject, openRecent } = require("./openproject");
const { quitter } = require("./quitting");
const { recentProjects } = require("./recents");
const { reveal } = require("./reveal");
const { PICK, clipsPage, menuTarget, nearestThere, pageOf, pickerOptions, sameOrigin, scratchRun, whatsNewText, windowBounds } = require("./rules");
const { markScratch, sayOpened } = require("./scratch");
const { startingWindow } = require("./splash");
const { starting } = require("./starting");
const { checkForUpdates } = require("./updates");
const { updating } = require("./updating");
const { watchEngine } = require("./watchdog");
const { windowPlace } = require("./windowplace");

const scratch = scratchRun(app.isPackaged, process.env);
if (scratch) {
  // before the single-instance lock, which lives in userData: the real app stays open beside this one
  fs.mkdirSync(scratch.userData, { recursive: true });
  app.setPath("userData", scratch.userData);
  app.setAppLogsPath(path.join(scratch.userData, "logs"));
} else carryOver(app.getPath("appData")); // MultiCut's settings, the first time BoothSync opens: before anything writes them

const DEV = !app.isPackaged;
const RELEASES_PAGE = "https://github.com/Aaron-Wickham/boothsync-releases/releases";
const USUAL = { width: 1440, height: 900, minWidth: 1100, minHeight: 700 };
const PAGE_PREFERENCES = { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false };
/**
 * This launch's key: the engine is started with it and answers only requests that carry it (its
 * windows as a cookie, this process as a header), so no other program on the Mac can drive it.
 */
const TOKEN = crypto.randomBytes(32).toString("hex");
const kept = (name) => path.join(app.getPath("userData"), name);

let win = null;
let settingsWin = null;
let engine = null;
let appOrigin = null; // the engine's pages, this launch: the only ones a window shows or the handlers answer
let engineWatch = null; // is the engine still answering (watchdog.js)
let menuState = {};
let pageListens = false; // the main window's page answers the menu from its first "menu:state" on
let openFirst = null; // chosen from Open Recent before that: opened then

const live = (w) => (w && !w.isDestroyed() ? w : undefined);
/** A question on `parent` (or on no window): the number of the button. */
const ask = async (parent, question) => (await dialog.showMessageBox(live(parent), question)).response;
const showLogs = () => shell.openPath(app.getPath("logs"));

const api = engineApi({ port: () => engine?.port, token: TOKEN });
const splash = startingWindow();
const frozen = frozenQuestion({ ask: (question) => ask(win, question) });
const recents = recentProjects({ file: kept("recent-projects.json"), get: api.get, changed: rebuildMenu });
const place = windowPlace(kept("window.json"));

const quit = quitter({
  engine: () => engine,
  frozen: () => !!engineWatch?.frozen,
  jobs: async () => {
    const jobs = await api.get("/api/jobs"); // every project's jobs and exports
    return Array.isArray(jobs) ? jobs : null;
  },
  ask: (question) => {
    if (live(win)) {
      if (win.isMinimized()) win.restore();
      win.show();
    }
    return ask(win, question);
  },
  asking: () => frozen.putAway(), // two questions on one window wait for each other
  hide: () => BrowserWindow.getAllWindows().forEach((w) => w.hide()),
  quit: () => app.quit(),
});

/** Quit with no engine to stop. */
function leave() {
  splash.close();
  quit.leave();
}

const start = starting({
  root: kept("runtime"),
  fetchImpl: (url, opts) => net.fetch(url, opts),
  splash,
  ask: (question) => ask(splash.window() ?? win, question),
  showLogs,
  quitting: quit.going,
  leave,
});

if (!app.requestSingleInstanceLock()) {
  app.quit(); // one BoothSync at a time: the second launch brings the first to the front
} else {
  app.on("second-instance", front);
  app.on("activate", front); // a click on the Dock icon
  app.whenReady().then(launch);
}

// ---- what the pages may ask for ------------------------------------------------------------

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
ipcMain.handle("app:logs", (e) => (trusted(e) ? showLogs() : null));
ipcMain.handle("app:settings", (e) => {
  if (trusted(e)) openSettings();
});
setupAbout({
  info: async () => {
    const health = await api.get("/api/health");
    return { version: app.getVersion(), engine: engineLine(health), folder: homeShort(health?.default_project_dir, os.homedir()) };
  },
  checkUpdates: (parent) => void checkForUpdates(parent, { quiet: false }),
  whatsNew,
  showLogs,
});
ipcMain.on("starting:quit", (e) => {
  if (e.sender === splash.window()?.webContents) app.quit(); // what was downloaded is kept for the next launch
});
ipcMain.on("menu:state", (e, state) => {
  if (!win || e.sender !== win.webContents || !trusted(e) || typeof state !== "object" || !state) return;
  // another project, this one renamed, or the list on All Projects changed (one removed): Open Recent follows
  const projectChanged = ["projectId", "projectName", "projects"].some((k) => state[k] !== menuState[k]);
  menuState = state;
  if (projectChanged) void recents.refresh();
  rebuildMenu();
  pageListens = true;
  const first = openFirst;
  openFirst = null;
  if (first) void openRecentProject(first);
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
      recent: recents.list(),
      openSettings,
      openAbout,
      showLogs,
      reveal: showInFinder,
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

/** Something didn't work: said on the window it was chosen from, or on the main one when that has closed since. */
function warn(parent, message, detail) {
  void ask(live(parent) ?? win, { type: "warning", message, detail, buttons: ["OK"] });
}

/** File › Open Project…: Finder's folder picker, the engine opens it, the window goes to it (openproject.js). */
async function openProjectFolder() {
  if (!win || !engine?.ready) return;
  const parent = inFront(); // the picker sits on the window it was chosen from; the project opens in the main one
  const id = await openProject({
    pickFolder: async () => {
      const r = await dialog.showOpenDialog(parent, pickerOptions("folder", { title: "Open a project folder", buttonLabel: "Open" }));
      return r.canceled ? null : r.filePaths[0] || null;
    },
    post: api.post,
    get: api.get,
    send: (id, arg) => {
      if (!win) return;
      front();
      win.webContents.send("menu:action", id, arg);
    },
    showError: (message, detail) => warn(parent, message, detail),
  });
  if (id) void recents.refresh();
}

/** File › Open Recent: the project, or what became of it; one that is gone leaves the menu. */
async function openRecentProject(project) {
  if (!pageListens) {
    openFirst = project; // still starting
    return;
  }
  const parent = inFront();
  const list = await openRecent({ project, get: api.get, send: sendToPage, showError: (message, detail) => warn(parent, message, detail) });
  if (list) recents.set(list);
}

async function showInFinder(what) {
  const id = menuState.projectId;
  const folder = id && (await recents.folderOf(id));
  if (!folder) return;
  await reveal({
    what,
    id,
    folder,
    get: api.get,
    exists: fs.existsSync,
    showIn: (p) => shell.showItemInFolder(p),
    open: (p) => void shell.openPath(p),
    away: (p) => warn(inFront(), "The folder your exports are saved in isn't there", `${homeShort(p, os.homedir())}\n\nConnect its drive, or change where it saves in Export.`),
  });
}

/** This version's notes: the same ones as its release on GitHub (the auto-release writes whatsnew.json into each build). */
async function whatsNew(parent = win) {
  const w = JSON.parse(fs.readFileSync(path.join(__dirname, "whatsnew.json"), "utf8"));
  const response = await ask(parent, {
    message: `What's new in BoothSync ${app.getVersion()}`,
    detail: whatsNewText(w.items),
    buttons: ["OK", "All Releases"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) shell.openExternal(RELEASES_PAGE);
}

// ---- the windows ---------------------------------------------------------------------------

/** The key as a cookie for the engine's pages, before a window loads them (gone when BoothSync quits). */
function keyFor(origin) {
  return session.defaultSession.cookies
    .set({ url: origin, name: "boothsync_token", value: TOKEN, httpOnly: true, sameSite: "strict" })
    .catch(() => {});
}

/** What both windows need: only BoothSync's pages in them, and a page that dies, freezes or doesn't load says so (crash.js). */
function look(w, leaveBy) {
  guard(w, { origin: () => appOrigin, openExternal: (url) => shell.openExternal(url) });
  // an engine that is away has its own message
  watchWindow(w, { dialog, origin: () => appOrigin, busy: () => quit.going() || !engine?.ready, leave: leaveBy });
  if (scratch) markScratch(w);
}

function openSettings() {
  if (settingsWin) return settingsWin.focus();
  if (!engine?.ready || !appOrigin) return;
  const origin = appOrigin;
  const w = new BrowserWindow({ width: 680, height: 760, minWidth: 560, title: "Settings", backgroundColor: "#000000", show: false, webPreferences: PAGE_PREFERENCES });
  settingsWin = w;
  look(w, { label: "Close", run: () => live(w)?.close() });
  w.once("ready-to-show", () => live(w)?.show());
  keyFor(origin).then(() => live(w)?.loadURL(`${origin}/settings`));
  w.on("closed", () => {
    settingsWin = null;
  });
}

function createWindow(port) {
  const origin = `http://127.0.0.1:${port}`;
  appOrigin = origin;
  pageListens = false;
  const w = new BrowserWindow({
    ...windowBounds(place.saved(), screen.getAllDisplays().map((d) => d.workArea), USUAL),
    minWidth: USUAL.minWidth,
    minHeight: USUAL.minHeight,
    backgroundColor: "#000000",
    title: "BoothSync",
    show: false,
    // BoothSync's own top bar is the title bar: the window buttons sit in it (html.is-app styles)
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 17 },
    webPreferences: PAGE_PREFERENCES,
  });
  win = w;
  look(w, { label: "Quit", run: () => void quit.request() });
  w.once("ready-to-show", () => {
    if (w.isDestroyed()) return;
    w.show();
    splash.close();
  });
  // full screen hides the window buttons: the top bar takes its room back
  const full = (on) => live(w)?.webContents.executeJavaScript(`document.documentElement.classList.toggle("is-fullscreen", ${on})`).catch(() => {});
  w.on("enter-full-screen", () => full(true));
  w.on("leave-full-screen", () => full(false));
  w.webContents.on("did-navigate-in-page", rebuildMenu); // a clip opened or closed: the same step, other menu items
  const savePlace = place.follow(w);
  rebuildMenu();
  keyFor(origin).then(() => {
    void recents.refresh();
    live(w)?.loadURL(origin + "/");
  });
  // the one window: closing it quits, so it asks the same question first
  w.on("close", (e) => {
    savePlace();
    if (quit.mayClose()) return;
    e.preventDefault();
    void quit.request();
  });
  w.on("closed", () => {
    if (win === w) win = null;
  });
  if (scratch) sayOpened(w, { origin, folder: scratch.userData, version: app.getVersion() });
}

/** Bring BoothSync's window forward (a second launch, the Dock icon), opening it again if it is gone. */
function front() {
  if (quit.going()) return;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } else if (splash.window()) {
    splash.window().focus();
  } else if (engine?.ready && engine.port) {
    createWindow(engine.port);
  }
}

// ---- starting ------------------------------------------------------------------------------

async function launch() {
  lockDown(session.defaultSession, () => appOrigin);
  rebuildMenu();
  splash.show();
  const cfg = { ...engineConfig(), token: TOKEN };
  if (cfg.mode === "repo" && app.isPackaged && updating(cfg.repo)) return openOnceUpdated(cfg.repo);
  if (cfg.mode === "runtime") {
    cfg.runtimeDir = await start.runtimeReady(cfg.runtime);
    if (quit.going()) return;
    if (!cfg.runtimeDir) return leave();
  }
  engine = new Engine(cfg, onEngineExit);
  const port = await startEngine();
  if (port === null) return;
  createWindow(port);
  watchForFreeze();
  // a newer BoothSync? asked once the window is up, then a few times a day while it stays open, quietly (nothing is said when there isn't one)
  const check = () => !quit.going() && void checkForUpdates(win, { quiet: true });
  setTimeout(check, 5000);
  setInterval(check, 6 * 60 * 60 * 1000).unref();
}

/** This Mac's own copy is being updated: wait for that, then open again as the new version (updating.js). */
async function openOnceUpdated(repo) {
  while (updating(repo)) {
    splash.say("Updating BoothSync…"); // each time: the window may still be loading the first
    await new Promise((r) => setTimeout(r, 1000));
    if (quit.going()) return;
  }
  app.relaunch();
  leave();
}

async function startEngine() {
  const port = await start.startEngine(engine);
  if (port !== null) quit.engineUp(engine.shared);
  return port;
}

function onEngineExit() {
  if (quit.going()) return;
  frozen.putAway();
  if (askStopped((question) => dialog.showMessageBoxSync(question), showLogs) === "quit") return leave();
  void restartEngine();
}

/** A new engine, and the window back on the screen that was open. */
async function restartEngine() {
  const at = win ? pageOf(win.webContents.getURL()) : "/";
  const port = await startEngine();
  if (port === null) return;
  splash.close(); // there when its engine was downloaded again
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
    answers: async () => quit.going() || !engine.ready || (await api.get("/api/health", 4000)) !== null,
    onFrozen: async () => {
      if (!(await frozen.restart(engine.shared)) || quit.going()) return;
      await engine.stop(1000);
      if (!quit.going()) await restartEngine();
    },
    onBack: () => frozen.putAway(),
  });
}

app.on("browser-window-focus", () => rebuildMenu()); // Undo and Redo follow the window in front
app.on("window-all-closed", () => app.quit()); // one window: closing it quits, the engine with it
app.on("before-quit", quit.beforeQuit);
process.on("exit", () => engine?.killNow()); // going down some other way: never leave the engine or its ffmpeg behind

// node --test test/  (npm test): src/main.js itself, with electron and the engine's process stood in for. The engine's
// answers come from a real local server. Nothing is opened, and nothing outside a scratch folder is read or written.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "src");
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms)); // the menu is made 30 ms after it is asked for
async function until(what, says) {
  for (const end = Date.now() + 5000; Date.now() < end; await settle(5)) if (says()) return;
  assert.fail(`never: ${what}`);
}

const NIGHT = { id: "p1", name: "Night set", folder: "/v/night", created_at: "2026-01-02" };
const DAY = { id: "p2", name: "Day set", folder: "/v/day", created_at: "2026-01-01" };

/** Open the app. Returns what it did: `on` (ipc handlers), `windows`, `menu()`, `asked` (dialogs), `quits`, … */
async function open(t, { lock = true, projects = [NIGHT, DAY], jobs = [], userData, starts = true, shared = false } = {}) {
  const folder = userData ?? fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-main-"));
  const it = { folder, projects, jobs, windows: [], menus: [], asked: [], answer: 0, quits: 0, handle: new Map(), on: new Map(), locks: 0, shown: [], opened: [], cookies: [], requests: [], engines: [], permissions: {} };

  const server = http.createServer((req, res) => {
    it.requests.push([req.method, req.url, req.headers["x-boothsync-token"]]);
    const body = { "/api/projects": it.projects, "/api/jobs": it.jobs, "/api/health": { ok: true, default_project_dir: "/v" } }[req.url];
    res.writeHead(body ? 200 : 404).end(JSON.stringify(body ?? {}));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  it.origin = `http://127.0.0.1:${port}`;

  class Contents extends EventEmitter {
    sent = [];
    url = "";
    send(...a) { this.sent.push(a); }
    getURL() { return this.url; }
    setWindowOpenHandler(fn) { this.opens = fn; }
    executeJavaScript = async () => true;
    insertCSS = async () => "";
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      Object.assign(this, { options, webContents: new Contents(), visible: false, gone: false });
      it.windows.push(this);
    }
    static getAllWindows = () => it.windows.filter((w) => !w.gone);
    static getFocusedWindow = () => it.front ?? null;
    static fromWebContents = (c) => it.windows.find((w) => w.webContents === c) ?? null;
    loadURL(url) { this.webContents.url = url; }
    loadFile(file) { this.webContents.url = `file://${file}`; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() { it.front = this; }
    isFocused() { return it.front === this; }
    isVisible() { return this.visible; }
    isMinimized() { return false; }
    isFullScreen() { return false; }
    isDestroyed() { return this.gone; }
    getNormalBounds() { return { x: 10, y: 10, width: 1200, height: 800 }; }
    setTitle(s) { this.title = s; }
    setMenu() {}
    destroy() { this.gone = true; this.emit("closed"); }
    close() {
      let held = false;
      this.emit("close", { preventDefault: () => (held = true) });
      if (!held) this.destroy();
    }
  }
  const app = Object.assign(new EventEmitter(), {
    name: "BoothSync",
    isPackaged: false,
    getVersion: () => "1.0.9",
    getName: () => "BoothSync",
    getPath: (name) => path.join(folder, name === "userData" ? "BoothSync" : name),
    requestSingleInstanceLock: () => (it.locks++, lock),
    whenReady: () => Promise.resolve(),
    quit() {
      it.quits++;
      let held = false;
      app.emit("before-quit", { preventDefault: () => (held = true) });
      it.left = !held;
    },
  });
  fs.mkdirSync(app.getPath("userData"), { recursive: true });
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (x) => x, setApplicationMenu: (x) => it.menus.push(x) },
    ipcMain: { handle: (c, fn) => it.handle.set(c, fn), on: (c, fn) => it.on.set(c, fn) },
    dialog: {
      showMessageBox: async (parent, question) => (it.asked.push({ parent, ...question }), { response: it.answer }),
      showMessageBoxSync: (question) => (it.asked.push(question), it.answer),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    net: { fetch: async () => assert.fail("nothing is downloaded") },
    Notification: class { static isSupported = () => false; },
    screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
    session: { defaultSession: {
      cookies: { set: async (c) => void it.cookies.push(c) },
      setPermissionRequestHandler: (fn) => (it.permissions.request = fn),
      setPermissionCheckHandler: (fn) => (it.permissions.check = fn),
    } },
    shell: { openExternal: (u) => it.opened.push(u), openPath: (p) => it.opened.push(p), showItemInFolder: (p) => it.shown.push(p) },
  };
  /** engine.js's, without a process: it is up at once, or when `it.up()` says so. */
  class Engine {
    constructor(cfg, onExit) {
      Object.assign(this, { cfg, onExit, ready: false, shared, stops: [], port: null });
      it.engines.push(this);
    }
    async start() {
      if (!starts && !this.waited) await new Promise((r) => (it.up = r));
      this.waited = true;
      this.ready = true;
      return (this.port = port);
    }
    async stop(ms) { this.stops.push(ms); this.ready = false; }
    killNow() { this.killed = true; }
  }

  const env = Object.fromEntries(["BOOTHSYNC_HOME", "BOOTHSYNC_PORT"].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(env)) delete process.env[k];
  for (const file of Object.keys(require.cache)) if (file.startsWith(SRC + path.sep)) delete require.cache[file];
  const load = Module._load;
  const leaving = process.listeners("exit");
  Module._load = function (request, ...rest) {
    if (request === "electron") return electron;
    if (request === "./engine") return { Engine };
    return load.call(this, request, ...rest);
  };
  const timers = [];
  const real = { setTimeout: global.setTimeout, setInterval: global.setInterval };
  // the update check's and the watch's timers don't outlive the test
  global.setTimeout = (...a) => { const x = real.setTimeout(...a); timers.push(x); return x; };
  global.setInterval = (...a) => { const x = real.setInterval(...a); timers.push(x); return x; };
  t.after(async () => {
    Module._load = load;
    Object.assign(global, real);
    timers.forEach((x) => clearTimeout(x));
    it.exit.forEach((fn) => process.removeListener("exit", fn));
    for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    if (!userData) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }); // the window's place may still be on its way
  });
  require(path.join(SRC, "main.js"));
  it.exit = process.listeners("exit").filter((fn) => !leaving.includes(fn));

  it.app = app;
  it.main = () => it.windows.find((w) => w.options.title === "BoothSync" && w.options.minWidth && !w.gone);
  it.splash = () => it.windows.find((w) => w.options.frame === false && !w.gone);
  it.menu = (...labels) => labels.reduce((items, label) => {
    const found = (items ?? []).find((x) => (typeof label === "string" ? x.label === label : label(x)));
    return found?.submenu ?? found;
  }, it.menus.at(-1));
  it.recent = () => (it.menu("File", "Open Recent") ?? []).map((x) => x.label);
  /** The main window's page is up, as its first "menu:state" says. */
  it.pageUp = (state = {}) => {
    const { webContents: c } = it.main();
    it.on.get("menu:state")({ sender: c, senderFrame: { url: c.url } }, state);
  };
  it.said = () => it.main().webContents.sent.filter(([channel]) => channel === "menu:action").map((a) => a.slice(1));
  return it;
}

test("it starts: the lock, the starting window, the menu, then one main window on the engine's pages", async (t) => {
  const it = await open(t);
  await until("the main window loads", () => it.main()?.webContents.url);
  assert.equal(it.locks, 1);
  assert.equal(it.engines.length, 1);
  assert.equal(it.main().webContents.url, `${it.origin}/`);
  assert.equal(it.windows.length, 2, "the starting window and the main one");
  assert.ok(it.splash(), "until the main window has something to show");
  it.main().emit("ready-to-show");
  assert.equal(it.splash(), undefined);
  assert.equal(it.main().visible, true);
  await until("the menu", () => it.recent().length);
  assert.deepEqual(it.menus.at(-1).map((m) => m.label ?? m.role), ["BoothSync", "File", "Edit", "View", "Go", "Playback", "Timeline", "windowMenu", "help"]);
  assert.equal(it.quits, 0);
});

test("the pages get no Node, and the engine gets this launch's key from its own windows and process only", async (t) => {
  const it = await open(t);
  await until("the projects are asked for", () => it.requests.length);
  for (const w of it.windows) {
    const { contextIsolation, sandbox, nodeIntegration } = w.options.webPreferences;
    assert.deepEqual({ contextIsolation, sandbox, nodeIntegration }, { contextIsolation: true, sandbox: true, nodeIntegration: false });
  }
  const { token } = it.engines[0].cfg;
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(it.cookies.map((c) => [c.url, c.value, c.httpOnly, c.sameSite]), [[it.origin, token, true, "strict"]]);
  assert.ok(it.requests.every(([, , sent]) => sent === token));
  assert.equal(it.permissions.check(null, "media", it.origin), false);
  assert.equal(it.permissions.check(null, "fullscreen", it.origin), true);
});

test("a second BoothSync leaves at once; the first comes forward", async (t) => {
  const second = await open(t, { lock: false });
  await settle();
  assert.ok(second.quits > 0);
  assert.equal(second.left, true);
  assert.equal(second.windows.length, 0);
  assert.equal(second.engines.length, 0);

  const first = await open(t);
  await until("the main window", () => first.main());
  first.app.emit("second-instance");
  assert.equal(first.front, first.main());
});

test("every request the pages can make is answered, and only for BoothSync's own page", async (t) => {
  const it = await open(t);
  await until("the main window loads", () => it.main()?.webContents.url);
  const asks = (file) => [...fs.readFileSync(path.join(SRC, file), "utf8").matchAll(/ipcRenderer\.(invoke|send)\("([^"]+)"/g)].map((m) => [m[1], m[2]]);
  const all = [...asks("preload.js"), ...asks("about/preload.js"), ...asks("about/starting-preload.js")];
  assert.ok(all.length >= 12);
  for (const [how, channel] of all) assert.ok((how === "invoke" ? it.handle : it.on).has(channel), `nothing answers ${channel}`);

  const { webContents: sender } = it.main();
  const own = { sender, senderFrame: { url: `${it.origin}/p/p1/cuts` } };
  assert.equal(await it.handle.get("app:version")(own), "1.0.9");
  it.handle.get("app:reveal")(own, it.folder);
  assert.deepEqual(it.shown, [it.folder]);
  for (const other of [{ sender, senderFrame: { url: "https://example.com/" } }, { sender: {}, senderFrame: { url: `${it.origin}/` } }]) {
    assert.equal(await it.handle.get("app:version")(other), null);
    assert.deepEqual(await it.handle.get("app:pick")(other, "folder"), { paths: [] });
    it.handle.get("app:reveal")(other, it.folder);
    it.handle.get("app:settings")(other);
  }
  assert.equal(it.shown.length, 1);
  assert.equal(it.windows.length, 2);
  it.handle.get("app:settings")(own);
  await settle();
  assert.equal(it.windows.at(-1).webContents.url, `${it.origin}/settings`);
});

test("a menu choice goes to the page; Show Project in Finder knows its folder", async (t) => {
  const it = await open(t);
  await until("the main window loads", () => it.main()?.webContents.url);
  it.pageUp({ projectId: "p2" });
  await settle();
  it.menu("File", "Export…").click();
  assert.equal(it.said().at(-1)[0], "file.export");
  it.menu("File", "Show Project in Finder").click();
  await until("Finder", () => it.shown.length);
  assert.deepEqual(it.shown, ["/v/day"]);
});

test("nothing running: quitting stops the engine, then leaves", async (t) => {
  const it = await open(t);
  await until("the main window", () => it.main());
  it.main().visible = true;
  it.app.quit();
  assert.equal(it.left, false, "held until the engine is down");
  await until("it leaves", () => it.left);
  assert.deepEqual(it.engines[0].stops, [5000]);
  assert.deepEqual(it.asked, []);
  assert.equal(it.main().visible, false);
});

test("work running: closing the window asks first, and Keep working keeps it", async (t) => {
  const it = await open(t, { jobs: [{ kind: "analyze", status: "running", project_id: "p1", project_name: "Night set" }] });
  await until("the main window", () => it.main());
  it.main().close();
  await until("the question", () => it.asked.length);
  await settle(20);
  assert.match(it.asked[0].detail, /Night set: Music analysis/);
  assert.equal(it.asked[0].parent, it.main());
  assert.deepEqual(it.engines[0].stops, []);
  it.answer = 1; // Quit anyway
  it.main().close();
  await until("it leaves", () => it.left);
  assert.equal(it.engines[0].stops.length, 1);
});

test("BoothSync.command's engine is left running, with no question", async (t) => {
  const it = await open(t, { shared: true, jobs: [{ kind: "analyze", status: "running" }] });
  await until("the main window", () => it.main());
  await settle(5);
  it.main().close();
  assert.equal(it.main(), undefined, "closed at once");
  it.app.emit("window-all-closed");
  assert.equal(it.left, true);
  assert.deepEqual([it.engines[0].stops, it.asked], [[], []]);
});

test("an engine that ended by itself: Restart puts the window back where it was", async (t) => {
  const it = await open(t);
  await until("the main window loads", () => it.main()?.webContents.url);
  const { webContents: page } = it.main();
  page.url = `${it.origin}/p/p1/cuts`;
  let loaded = 0;
  it.main().loadURL = (url) => (loaded++, (page.url = url));
  it.engines[0].ready = false;
  it.engines[0].onExit(1, null);
  await until("the page is loaded again", () => loaded);
  assert.match(it.asked[0].message, /stopped working/);
  assert.equal(page.url, `${it.origin}/p/p1/cuts`);
  assert.equal(it.quits, 0);
});

test("going down some other way never leaves the engine behind", async (t) => {
  const it = await open(t);
  await until("the main window", () => it.main());
  it.exit.forEach((fn) => fn());
  assert.equal(it.engines[0].killed, true);
});

test("Open Recent shows the last launch's list at once, and the engine's own once it answers", async (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "boothsync-main-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const first = await open(t, { userData });
  await until("the list", () => first.recent().length === 2);

  const next = await open(t, { userData, starts: false, projects: [DAY] });
  await settle();
  assert.equal(next.requests.length, 0, "the engine isn't up yet");
  assert.deepEqual(next.recent(), ["Night set", "Day set"]);
  assert.equal(next.menu("File", "Open Recent").length, 2);

  // chosen before there is a window to show it in: opened once there is
  next.menu("File", "Open Recent", "Day set").click();
  next.up();
  await until("the main window loads", () => next.main()?.webContents.url);
  assert.deepEqual(next.said(), []);
  next.pageUp();
  await until("it opens", () => next.said().length);
  assert.deepEqual(next.said(), [["file.open", "p2"]]);

  await until("the one that is gone leaves the menu", () => next.recent().length === 1);
  assert.deepEqual(next.recent(), ["Day set"]);
  next.pageUp({ projectId: "p2" });
  await settle();
  assert.deepEqual(next.said().length, 1, "opened once");
});

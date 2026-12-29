// scripts/make-art.js draws the app's icon, the installer's window and the link preview. Here it runs with a stand-in for
// Electron, the disk and macOS's tools, so nothing is drawn or written: which picture goes where, and at what size.
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DESKTOP = path.join(__dirname, "..");
const script = path.join(DESKTOP, "scripts", "make-art.js");
const rel = (p) => path.relative(path.join(DESKTOP, ".."), p);

/** Runs the script; `loadFile` may fail. What it wrote (path: what was drawn), the tools it ran, and how it ended. */
async function run({ fail = false } = {}) {
  const wrote = {};
  const pages = {};
  const tools = [];
  const removed = [];
  let page = null;
  let size = null;
  let quit;
  const done = new Promise((r) => (quit = r));
  class BrowserWindow {
    setContentSize(w, h) { size = [w, h]; }
    async loadFile(file) {
      if (fail) throw new Error("no page");
      page = file;
    }
    webContents = {
      setZoomFactor() {},
      executeJavaScript: async () => true,
      capturePage: async ({ width, height }) => ({ getSize: () => ({ width, height }), toPNG: () => ({ page: pages[page] ?? rel(page), size: [width, height] }) }),
    };
  }
  const real = { existsSync: fs.existsSync, readFileSync: fs.readFileSync };
  const fake = {
    ...real,
    mkdirSync() {},
    rmSync: (p) => removed.push(rel(p)),
    copyFileSync: (a, b) => void (wrote[rel(b)] = wrote[rel(a)]),
    writeFileSync(p, data) {
      if (p.endsWith(".svg.html")) pages[p] = path.basename(p, ".html");
      else wrote[rel(p)] = data;
    },
  };
  const process = { exitCode: 0 };
  const modules = {
    "node:fs": fake,
    "node:path": path,
    "node:child_process": { execFileSync: (cmd, args) => tools.push([cmd, ...args]) },
    electron: { app: { disableHardwareAcceleration() {}, whenReady: async () => {}, quit: () => quit() }, BrowserWindow },
  };
  vm.runInNewContext(fs.readFileSync(script, "utf8"), {
    require: (m) => modules[m],
    __dirname: path.dirname(script),
    process,
    console: { log() {}, error() {} },
    setTimeout: (fn) => queueMicrotask(fn),
  });
  await done;
  assert.ok(size === null || size.every(Number.isInteger));
  return { wrote, tools, removed, exitCode: process.exitCode };
}

test("the icon at every size macOS asks for: the small drawing at 32 px and under", async () => {
  const { wrote, tools } = await run();
  const set = Object.entries(wrote).filter(([p]) => p.includes(".iconset/")).map(([p, d]) => [path.basename(p, ".png"), d.size[0], d.page]);
  assert.equal(set.length, 10);
  for (const [name, px, page] of set) {
    const [, base, twice] = /^icon_(\d+)x\1(@2x)?$/.exec(name);
    assert.equal(px, Number(base) * (twice ? 2 : 1), name);
    assert.equal(page, px <= 32 ? "app-icon-small.svg" : "app-icon.svg", name);
  }
  assert.ok(tools.some(([cmd, , , , , out]) => cmd === "iconutil" && rel(out) === "desktop/build/icon.icns"));
  assert.deepEqual(wrote["desktop/build/icon.png"].size, [1024, 1024]);
});

test("the installer's window at 1x and 2x, and the link preview at 1280 by 640", async () => {
  const { wrote, tools, removed, exitCode } = await run();
  assert.deepEqual([wrote["desktop/build/.art/bg.png"].size, wrote["desktop/build/.art/bg@2x.png"].size], [[540, 380], [1080, 760]]);
  assert.ok(tools.some((t) => t[0] === "tiffutil" && rel(t.at(-1)) === "desktop/build/background.tiff"));
  assert.deepEqual(wrote["docs/brand/social-preview.png"].size, [1280, 640]);
  assert.ok(removed.includes("desktop/build/.art"));
  assert.equal(exitCode, 0);
});

test("a page that won't load: it says it failed, and still clears its scratch folder", async () => {
  const { removed, exitCode, wrote } = await run({ fail: true });
  assert.equal(exitCode, 1);
  assert.ok(removed.includes("desktop/build/.art"));
  assert.deepEqual(wrote, {});
});

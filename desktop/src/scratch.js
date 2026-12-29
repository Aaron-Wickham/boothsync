// A run on scratch settings (rules.js scratchRun), beside the real app: it says so, so it is never taken for it, and
// leaves a note once it has drawn a screen, for scripts/smoke-app.sh (test/scratch.test.js).
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { sameOrigin } = require("./rules");

const TAG = 'body::after{content:"Scratch copy";position:fixed;top:0;left:50%;transform:translateX(-50%);z-index:9999;pointer-events:none;font:10px/12px system-ui;color:#fff;background:#444;padding:0 6px;border-radius:0 0 4px 4px}';

/** In the window's title, and small at the top of its page. */
function markScratch(w) {
  w.on("page-title-updated", (e, title) => {
    e.preventDefault();
    w.setTitle(`Scratch copy · ${title}`);
  });
  w.webContents.on("dom-ready", () => {
    void w.webContents.insertCSS(TAG).catch(() => {});
  });
}

/** `<folder>/opened`, with the version, once the first screen at `origin` is drawn: how the smoke test knows the packed app opens. */
function sayOpened(w, { origin, folder, version, everyMs = 500 }) {
  const look = setInterval(async () => {
    if (w.isDestroyed()) return clearInterval(look);
    if (!sameOrigin(w.webContents.getURL(), origin)) return;
    const drawn = await w.webContents.executeJavaScript('(document.getElementById("root")?.childElementCount ?? 0) > 0').catch(() => false);
    if (!drawn) return;
    clearInterval(look);
    fs.writeFile(path.join(folder, "opened"), `${version}\n`, () => {});
  }, everyMs);
}

module.exports = { markScratch, sayOpened };

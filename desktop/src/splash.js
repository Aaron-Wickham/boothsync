// "Starting BoothSync…" (about/starting.html): something on screen at once, since the engine takes a few seconds,
// the first time a minute or more. Gone when the main window has something to show.
"use strict";
const path = require("node:path");
const { BrowserWindow } = require("electron");

const ABOUT = path.join(__dirname, "about");

function startingWindow() {
  let splash = null;
  const live = () => (splash && !splash.isDestroyed() ? splash : null);
  return {
    /** The window while it is up, else null. */
    window: live,
    show() {
      if (live()) return;
      const w = new BrowserWindow({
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
        webPreferences: { preload: path.join(ABOUT, "starting-preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
      });
      splash = w;
      w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      w.webContents.on("will-navigate", (e) => e.preventDefault());
      w.once("ready-to-show", () => w.isDestroyed() || w.show());
      w.on("closed", () => {
        if (splash === w) splash = null;
      });
      w.loadFile(path.join(ABOUT, "starting.html"));
    },
    /** What it says (its bar: a fraction, or null for the moving one; `cancel`: with a Cancel button). */
    say(text, fraction = null, cancel = false) {
      live()?.webContents.send("starting:status", { text, fraction, cancel });
    },
    close() {
      const w = live();
      splash = null;
      w?.destroy();
    },
  };
}

module.exports = { startingWindow };

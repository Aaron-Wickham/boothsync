// The only native features the screens can reach (contextIsolation: no Node in the page). The UI
// checks for `window.boothsync` and falls back to the browser's ways without it.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("boothsync", {
  isApp: true,
  version: () => ipcRenderer.invoke("app:version"),
  /** Finder's picker: "files" | "folder" | "audio" | "sounds" | "tracks" | "history" | "locate" | "colour" -> {paths} ([] when cancelled) */
  pick: (kind) => ipcRenderer.invoke("app:pick", kind),
  /** A dropped File's real place on disk (a browser can't tell; the app can) */
  pathForFile: (file) => webUtils.getPathForFile(file),
  /** A notification when the window isn't in front (a long job finished) */
  notify: (title, body) => ipcRenderer.invoke("app:notify", title, body),
  /** The menu bar's choices: cb(id, arg); returns the unsubscribe */
  onMenu: (cb) => {
    const fn = (_e, id, arg) => cb(id, arg);
    ipcRenderer.on("menu:action", fn);
    return () => ipcRenderer.removeListener("menu:action", fn);
  },
  /** What is open and selected, so the menu bar can grey out what doesn't apply */
  setMenuState: (state) => ipcRenderer.send("menu:state", state),
  /** Show a file or folder in Finder (only one that exists) */
  reveal: (p) => ipcRenderer.invoke("app:reveal", p),
  showLogs: () => ipcRenderer.invoke("app:logs"),
  /** The Settings window (the same as BoothSync > Settings…) */
  openSettings: () => ipcRenderer.invoke("app:settings"),
});

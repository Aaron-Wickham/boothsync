// The only native features the screens can reach (contextIsolation: no Node in the page). The UI
// checks for `window.multicut` and falls back to the browser's ways without it.
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("multicut", {
  isApp: true,
  version: () => ipcRenderer.invoke("app:version"),
  /** Finder's picker: "files" | "folder" | "audio" | "tracks" -> {paths} ([] when cancelled) */
  pick: (kind) => ipcRenderer.invoke("app:pick", kind),
  /** A dropped File's real place on disk (a browser can't tell; the app can) */
  pathForFile: (file) => webUtils.getPathForFile(file),
  /** A notification when the window isn't in front (a long job finished) */
  notify: (title, body) => ipcRenderer.invoke("app:notify", title, body),
});

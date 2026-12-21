// All the About window can reach (contextIsolation, sandbox: no Node in the page). src/about.js answers.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("about", {
  /** {version, engine, folder}: "0.1.0", "Running · Apple GPU", "~/.boothsync/projects" */
  info: () => ipcRenderer.invoke("about:info"),
  checkForUpdates: () => ipcRenderer.invoke("about:updates"),
  whatsNew: () => ipcRenderer.invoke("about:whatsnew"),
  licences: () => ipcRenderer.invoke("about:licences"),
  showLogs: () => ipcRenderer.invoke("about:logs"),
});

"use strict";
const { Menu, shell, app } = require("electron");

/**
 * The menu bar. Undo and redo are left to the page: MultiCut has its own history (⌘Z / ⇧⌘Z on the
 * timeline), so the menu must not take those keys. Copy, paste and select all stay for text fields.
 */
function buildMenu(win, { logsDir, dev }) {
  const go = (p) => () => win.webContents.loadURL(new URL(p, win.webContents.getURL()).toString());
  const template = [
    { role: "appMenu" },
    {
      label: "File",
      submenu: [
        { label: "Projects", accelerator: "CmdOrCtrl+Shift+O", click: go("/") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(dev ? [{ role: "toggleDevTools" }] : []),
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Show MultiCut's logs", click: () => shell.openPath(logsDir) },
        { label: `MultiCut ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

module.exports = { buildMenu };

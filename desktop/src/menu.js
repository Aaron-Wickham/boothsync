// The menu bar. Every item is an action the screens already have: it is sent to the page
// (ui/src/lib/appMenu.ts), which presses the same key or calls the same function. Keys the page
// itself answers (Space, Y, D, ⌥1 …) are shown but not taken (registerAccelerator: false), so
// typing in a field still types. Items grey out from what the page reports (`state`).
"use strict";
const { Menu, app } = require("electron");

const STEPS = [
  ["import", "Import", "Alt+1"], ["sync", "Sync", "Alt+2"], ["drops", "Drops", "Alt+3"], ["cuts", "Cuts", "Alt+4"],
  ["motion", "Motion", "Alt+5"], ["export", "Export", "Alt+6"], ["clips", "Clips", "Alt+7"],
];
const TIMELINE = new Set(["drops", "cuts", "motion", "export", "clips"]);

/**
 * @param {object} o
 * @param {(id: string, arg?: string) => void} o.send   to the page
 * @param {object} o.state  what the page reported
 * @param {{id: string, name: string}[]} o.recent
 * @param {() => void} o.openSettings
 * @param {() => void} o.openAbout
 * @param {() => void} o.showLogs
 * @param {(what: "project"|"exports") => void} o.reveal
 * @param {() => void} o.openProject  File › Open Project…: Finder's folder picker, then the project (main.js)
 * @param {() => void} o.whatsNew
 * @param {() => void} o.checkUpdates
 * @param {boolean} [o.nativeEdit]  a window other than the main one is in front: Undo / Redo are its text field's
 * @param {boolean} o.dev
 */
function buildMenu(o) {
  const s = o.state || {};
  const project = !!s.projectId;
  const timeline = project && TIMELINE.has(s.screen);
  const edit = timeline && !!s.hasEdit;
  const sel = s.selection || null;
  const item = (label, id, extra = {}) => ({ label, click: () => o.send(id, extra.arg), ...extra });
  const key = (accel) => ({ accelerator: accel, registerAccelerator: false }); // shown; the page answers the key

  const template = [
    {
      label: app.name,
      submenu: [
        { label: `About ${app.name}`, click: o.openAbout },
        { type: "separator" },
        { label: "Settings…", accelerator: "CmdOrCtrl+,", click: o.openSettings },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        item("New Project…", "file.new", { accelerator: "CmdOrCtrl+N" }),
        { label: "Open Project…", accelerator: "CmdOrCtrl+O", click: () => o.openProject?.() },
        item("All Projects", "file.projects"),
        {
          label: "Open Recent",
          enabled: o.recent.length > 0,
          submenu: o.recent.map((p) => item(p.name, "file.open", { arg: p.id, checked: p.id === s.projectId, type: p.id === s.projectId ? "checkbox" : "normal" })),
        },
        item("Close Project", "file.close", { accelerator: "CmdOrCtrl+Shift+W", enabled: project }),
        { type: "separator" },
        item("Choose Music…", "file.master", { ...key("Shift+M"), enabled: project }),
        item("Add Camera", "file.camera", { ...key("Shift+A"), enabled: project }),
        item("Add Track Files…", "file.trackFiles", { enabled: project }),
        item("Tracklist from SoundCloud…", "file.soundcloud", { enabled: project }),
        item("Re-run Music Analysis", "file.reanalyze", { enabled: project }),
        { type: "separator" },
        item("Export to Premiere…", "file.export", { accelerator: "CmdOrCtrl+E", enabled: project }),
        item("Copy YouTube Chapters", "file.chapters", { accelerator: "CmdOrCtrl+Shift+C", enabled: project }),
        { label: "Show Project in Finder", enabled: project, click: () => o.reveal("project") },
        { label: "Show Exports in Finder", enabled: project, click: () => o.reveal("exports") },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        // the edit's own Undo and Redo in the main window; a text field's in Settings or About
        ...(o.nativeEdit
          ? [{ role: "undo" }, { role: "redo" }]
          : [
              item(s.undoLabel ? `Undo ${s.undoLabel}` : "Undo", "edit.undo", { accelerator: "CmdOrCtrl+Z" }),
              item(s.redoLabel ? `Redo ${s.redoLabel}` : "Redo", "edit.redo", { accelerator: "CmdOrCtrl+Shift+Z" }),
            ]),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        item("Program", "view.program", { ...key("P"), type: "checkbox", checked: !!s.program, enabled: edit }),
        item("Effects in Preview", "view.effects", { ...key("Shift+E"), type: "checkbox", checked: !!s.effects, enabled: edit }),
        { type: "separator" },
        item("Zoom In", "view.zoomIn", { ...key("="), enabled: timeline }),
        item("Zoom Out", "view.zoomOut", { ...key("-"), enabled: timeline }),
        item("Zoom to Fit", "view.zoomFit", { ...key("\\"), enabled: timeline }),
        { type: "separator" },
        item("Show Possible Drops", "view.suggested", { type: "checkbox", checked: !!s.showSuggested, enabled: timeline }),
        item("Show Beat Warnings", "view.warnings", { type: "checkbox", checked: !!s.showWarnings, enabled: timeline }),
        item("Show Jobs", "view.jobs", { ...key("Shift+J"), enabled: project }),
        { type: "separator" },
        { role: "togglefullscreen" },
        ...(o.dev ? [{ role: "reload" }, { role: "toggleDevTools" }] : []),
      ],
    },
    {
      label: "Go",
      submenu: [
        ...STEPS.map(([id, label, accel]) => item(label, "go.step", { arg: id, ...key(accel), enabled: project, type: "checkbox", checked: s.screen === id })),
        { type: "separator" },
        item("Next Thing to Check", "go.check", { ...key("Shift+N"), enabled: timeline }),
        item("Previous Drop", "go.prevDrop", { ...key("["), enabled: timeline }),
        item("Next Drop", "go.nextDrop", { ...key("]"), enabled: timeline }),
        item("Previous Possible Drop", "go.prevMaybe", { ...key("Alt+["), enabled: timeline }),
        item("Next Possible Drop", "go.nextMaybe", { ...key("Alt+]"), enabled: timeline }),
        item("Previous Cut", "go.prevCut", { ...key(","), enabled: edit }),
        item("Next Cut", "go.nextCut", { ...key("."), enabled: edit }),
      ],
    },
    {
      label: "Playback",
      submenu: [
        item("Play / Pause", "play.toggle", { ...key("Space"), enabled: timeline }),
        item("Play from 2 Bars Before", "play.preroll", { ...key("A"), enabled: timeline && !!sel }),
        item("Back 5 Seconds", "play.back5", { ...key("J"), enabled: timeline }),
        item("Back 1 Frame", "play.frameBack", { ...key("Left"), enabled: timeline }),
        item("Forward 1 Frame", "play.frameFwd", { ...key("Right"), enabled: timeline }),
        { type: "separator" },
        item("Go to Start of Music", "play.start", { ...key("Shift+Home"), enabled: timeline }),
        item("Go to End of Music", "play.end", { ...key("Shift+End"), enabled: timeline }),
        item("Speak Timecode", "play.timecode", { ...key("T"), enabled: timeline }),
      ],
    },
    {
      label: "Timeline",
      submenu: [
        { label: "Drops", enabled: false },
        item("Confirm Drop", "tl.confirm", { ...key("Y"), enabled: timeline }),
        item("Not a Drop", "tl.notDrop", { ...key("N"), enabled: timeline }),
        item("Add Drop at Playhead", "tl.addDrop", { ...key("D"), enabled: timeline }),
        item("Remove Drop", "tl.removeDrop", { ...key("Backspace"), enabled: timeline && sel === "drop" }),
        item("Watch Every Drop", "tl.watch", { enabled: timeline }),
        { type: "separator" },
        { label: "Songs", enabled: false },
        item("Split Song at Playhead", "tl.split", { ...key("S"), enabled: timeline }),
        item("Rename…", "tl.rename", { ...key("R"), enabled: timeline && (sel === "song" || sel === "part") }),
        { type: "separator" },
        { label: "Cuts", enabled: false },
        item("Lock / Unlock", "tl.lock", { ...key("Shift+L"), enabled: edit }),
        item("Re-cut", "tl.reroll", { ...key("Shift+R"), enabled: edit && !!sel }),
        item("Re-cut All", "tl.rerollAll", { enabled: edit }),
        {
          label: "Camera",
          enabled: edit,
          submenu: Array.from({ length: Math.max(1, Math.min(6, s.cameras || 0)) }, (_, i) =>
            item(`Camera ${i + 1}`, `tl.camera${i + 1}`, { ...key(String(i + 1)), enabled: edit && i < (s.cameras || 0) })),
        },
        { type: "separator" },
        { label: "Clips", enabled: false },
        item("Add Clip", "tl.addClip", { ...key("C"), enabled: timeline && !!sel }),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        item("Keyboard Shortcuts", "help.shortcuts", key("Shift+/")),
        item(s.tour ? s.tour : "Show This Screen's Tour", "help.tour", { enabled: !!s.tour }),
        {
          label: "Show Tour",
          enabled: project,
          submenu: STEPS.filter(([id]) => id !== "export").map(([id, label]) => item(label, "help.tourStep", { arg: id })),
        },
        { type: "separator" },
        { label: "What's New", click: () => o.whatsNew() },
        { label: "Check for Updates…", click: o.checkUpdates },
        { label: "Show Logs", click: o.showLogs },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  return template;
}

module.exports = { buildMenu };

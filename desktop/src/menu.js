// The menu bar. Every item is an action the screens already have: it is sent to the page
// (ui/src/lib/appMenu.ts), which presses the same key or calls the same function. Keys the page
// itself answers (Space, Y, D, ⌥1 …) are shown but not taken, so typing in a field still types:
// registerAccelerator: false does that on Windows and Linux. A Mac's menu bar takes every key the
// page let through (a letter typed in a field, an arrow in one), so there such an item does
// nothing when its key chose it (`triggeredByAccelerator`); a click on it still acts. Items grey out from what the page reports (`state`).
"use strict";
const { Menu, app } = require("electron");

const STEPS = [
  ["import", "Import", "Alt+1"], ["sync", "Sync", "Alt+2"], ["drops", "Drops", "Alt+3"], ["cuts", "Cuts", "Alt+4"],
  ["motion", "Motion", "Alt+5"], ["colour", "Color", "Alt+6"], ["clips", "Clips", "Alt+7"], ["export", "Export", "Alt+8"],
];
// a whole event: each of its sets has the steps above in a project of its own
const EVENT_STEPS = [STEPS[0], STEPS[1], ["sets", "Sets", "Alt+3"]];
const TIMELINE = new Set(["drops", "cuts", "motion", "colour", "clips", "export"]);
// the steps whose tour opens as soon as you are there: the Clips tour is an open clip's, not the list's
const TOURS = STEPS.filter(([id]) => id !== "clips");

// the cameras with a key: 1 to 9 (ui/src/lib/appMenu.ts has the same)
const CAMERA_KEYS = 9;
const NAME_SHOWN = 48; // a native menu can't wrap: a longer camera name keeps its start and its end

/** A camera's name as a menu item: "&" would be read as a shortcut mark and vanish, so it is doubled. */
function cameraLabel(name, n) {
  const all = [...(typeof name === "string" && name.trim() ? name.trim() : `Camera ${n}`)];
  const half = (NAME_SHOWN - 1) / 2;
  const shown = all.length > NAME_SHOWN ? [...all.slice(0, Math.ceil(half)), "…", ...all.slice(-Math.floor(half))] : all;
  return shown.join("").replace(/&/g, "&&");
}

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
 * @param {(p: {id: string, name: string}) => void} o.openRecent  File › Open Recent: the project, or a line saying it is gone (main.js)
 * @param {() => void} o.whatsNew
 * @param {() => void} o.checkUpdates
 * @param {boolean} [o.nativeEdit]  a window other than the main one is in front: Undo / Redo are its text field's
 * @param {"list"|"clip"|null} [o.clips]  on the Clips step: its list (no timeline there), or one clip open (rules.js clipsPage)
 * @param {boolean} o.dev
 */
function buildMenu(o) {
  const s = o.state || {};
  const project = !!s.projectId;
  const work = project && !s.event; // what a set has and the whole event doesn't: songs, cuts, an export
  const sets = project && s.screen === "sets"; // it plays and zooms as the timeline does
  const list = project && o.clips === "list"; // the clips' cards: nothing to play, zoom or step through
  const clip = project && o.clips === "clip"; // one clip: its own edit, apart from the full set's
  const page = project && s.screen === "export"; // Export has no timeline: only Play / Pause
  const timeline = project && TIMELINE.has(s.screen) && !list && !page;
  const edit = timeline && !!s.hasEdit;
  // the full set's own: with a clip open, [ and ] move the clip's start and end instead of going to a drop, and
  // the drops, the songs, a camera and Re-cut All would leave the clip and change the full set
  const set = timeline && !clip;
  const setEdit = edit && !clip;
  const sel = s.selection || null;
  // a dialog open on the page has to be answered first: what the page would do waits, greyed (a popover or a tour
  // card just closes, ui/src/lib/useAppMenu.ts). Undo and Redo stay: they are a text field's own while one is typed in
  const item = (label, id, extra = {}) => ({ label, click: (_item, _window, event) => (extra.registerAccelerator === false && event?.triggeredByAccelerator ? undefined : o.send(id, extra.arg)), ...extra, ...(s.dialog && !id.startsWith("edit.") ? { enabled: false } : {}) });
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
        { label: "Open Project…", accelerator: "CmdOrCtrl+O", click: () => o.openProject?.(), enabled: !s.dialog },
        item("All Projects", "file.projects"),
        {
          label: "Open Recent",
          enabled: o.recent.length > 0,
          submenu: o.recent.map((p) => ({ label: p.name, click: () => o.openRecent(p), enabled: !s.dialog, checked: p.id === s.projectId, type: p.id === s.projectId ? "checkbox" : "normal" })),
        },
        item("Close Project", "file.close", { accelerator: "CmdOrCtrl+Shift+W", enabled: project }),
        { type: "separator" },
        item("Choose Music…", "file.master", { ...key("Shift+M"), enabled: project }),
        item("Add Camera", "file.camera", { ...key("Shift+A"), enabled: project }),
        item("Add Track Files…", "file.trackFiles", { enabled: work }),
        item("Tracklist from SoundCloud…", "file.soundcloud", { enabled: work }),
        item("Re-run Music Analysis", "file.reanalyze", { enabled: work }),
        { type: "separator" },
        item("Export…", "file.export", { accelerator: "CmdOrCtrl+E", enabled: work }),
        item("Copy YouTube Chapters", "file.chapters", { accelerator: "CmdOrCtrl+Shift+C", enabled: work }),
        { label: "Show Project in Finder", enabled: project, click: () => o.reveal("project") },
        { label: "Show Exports in Finder", enabled: work, click: () => o.reveal("exports") },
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
        item("Program", "view.program", { ...key("P"), type: "checkbox", checked: !!s.program, enabled: setEdit }),
        item("Effects in Preview", "view.effects", { ...key("Shift+E"), type: "checkbox", checked: !!s.effects, enabled: edit }),
        { type: "separator" },
        item("Zoom In", "view.zoomIn", { ...key("="), enabled: timeline || sets }),
        item("Zoom Out", "view.zoomOut", { ...key("-"), enabled: timeline || sets }),
        item("Zoom to Fit", "view.zoomFit", { ...key("\\"), enabled: timeline || sets }),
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
        ...(s.event ? EVENT_STEPS : STEPS).map(([id, label, accel]) => item(label, "go.step", { arg: id, ...key(accel), enabled: project, type: "checkbox", checked: s.screen === id })),
        { type: "separator" },
        item("Next Thing to Check", "go.check", { ...key("Shift+N"), enabled: set }),
        item("Previous Drop", "go.prevDrop", { ...key("["), enabled: set }),
        item("Next Drop", "go.nextDrop", { ...key("]"), enabled: set }),
        item("Previous Possible Drop", "go.prevMaybe", { ...key("Alt+["), enabled: set }),
        item("Next Possible Drop", "go.nextMaybe", { ...key("Alt+]"), enabled: set }),
        item("Previous Cut", "go.prevCut", { ...key(","), enabled: edit }),
        item("Next Cut", "go.nextCut", { ...key("."), enabled: edit }),
      ],
    },
    {
      label: "Playback",
      submenu: [
        item("Play / Pause", "play.toggle", { ...key("Space"), enabled: timeline || page || sets }),
        item("Play from 2 Bars Before", "play.preroll", { ...key("A"), enabled: timeline && !!sel }),
        item("Back 5 Seconds", "play.back5", { ...key("J"), enabled: timeline || sets }),
        item("Back 1 Frame", "play.frameBack", { ...key("Left"), enabled: timeline || sets }),
        item("Forward 1 Frame", "play.frameFwd", { ...key("Right"), enabled: timeline || sets }),
        { type: "separator" },
        item("Go to Start of Music", "play.start", { ...key("Shift+Home"), enabled: timeline || sets }),
        item("Go to End of Music", "play.end", { ...key("Shift+End"), enabled: timeline || sets }),
        item("Speak Timecode", "play.timecode", { ...key("T"), enabled: timeline }),
      ],
    },
    {
      label: "Timeline",
      submenu: [
        { label: "Drops", enabled: false },
        item("Confirm Drop", "tl.confirm", { ...key("Y"), enabled: set }),
        item("Not a Drop", "tl.notDrop", { ...key("N"), enabled: set }),
        item("Add Drop at Playhead", "tl.addDrop", { ...key("D"), enabled: set }),
        item("Remove Drop", "tl.removeDrop", { ...key("Backspace"), enabled: set && sel === "drop" }),
        item("Watch Every Drop", "tl.watch", { enabled: set }),
        { type: "separator" },
        { label: "Songs", enabled: false },
        item("Split Song at Playhead", "tl.split", { ...key("S"), enabled: set }),
        item("Rename…", "tl.rename", { ...key("R"), enabled: set && (sel === "song" || sel === "part") }),
        { type: "separator" },
        { label: "Cuts", enabled: false },
        item("Lock / Unlock", "tl.lock", { ...key("Shift+L"), enabled: edit }),
        item("Re-cut", "tl.reroll", { ...key("Shift+R"), enabled: edit && !!sel }),
        item("Re-cut All", "tl.rerollAll", { enabled: setEdit }),
        {
          label: "Camera",
          enabled: setEdit,
          // every camera by its name, in camera order; past the ninth there is no key
          submenu: Array.from({ length: Math.max(1, s.cameras || 0) }, (_, i) =>
            item(cameraLabel(s.cameraNames?.[i], i + 1), `tl.camera${i + 1}`, { ...(i < CAMERA_KEYS ? key(String(i + 1)) : {}), enabled: setEdit && i < (s.cameras || 0) })),
        },
        { type: "separator" },
        { label: "Clips", enabled: false },
        item("Add Clip", "tl.addClip", { ...key("C"), enabled: list || (set && !!sel) }),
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
          submenu: TOURS.filter(([id]) => work || id === "import" || id === "sync").map(([id, label]) => item(label, "help.tourStep", { arg: id })),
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

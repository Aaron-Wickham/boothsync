// The shell's decisions, with no Electron in them (test/rules.test.js): which engine to use, which
// pages a window may show, what a page may ask the Mac for, whether quitting needs asking, and where
// the window goes back to.
"use strict";
const path = require("node:path");

/** The origin of a URL ("http://127.0.0.1:8765"), or null when it isn't one. */
function originOf(url) {
  try {
    const o = new URL(String(url)).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

/** Is `url` one of the app's own pages? The whole origin, not its start ("…:8765.evil.com" isn't). */
function sameOrigin(url, origin) {
  const o = originOf(url);
  return o !== null && o === originOf(origin);
}

/**
 * A run on scratch settings: BOOTHSYNC_HOME is set, to try BoothSync beside the real app. It must not meet it: its
 * own folder for what the app itself keeps, and its own engine on `port` (BOOTHSYNC_PORT, or null for any free one;
 * never 8765, where the real app's engine may be). A packaged app is one only when both are set and the port isn't
 * 8765 (a build launched from a terminal to try it): an installed app with only BOOTHSYNC_HOME set is someone's
 * real one, with its data kept elsewhere. Null for every other run.
 */
function scratchRun(packaged, env) {
  const home = env.BOOTHSYNC_HOME;
  if (!home || !path.isAbsolute(home)) return null;
  const n = Number(env.BOOTHSYNC_PORT);
  const port = Number.isInteger(n) && n > 0 && n < 65536 && n !== 8765 ? n : null;
  if (packaged && port === null) return null;
  return { home, userData: path.join(home, "desktop"), port, ui: env.BOOTHSYNC_UI_DIST || null };
}

/**
 * What to do about the usual port.
 * @param {object} o
 * @param {boolean} o.healthy     an engine answers /api/health there
 * @param {number|null} o.probe   that engine's answer to a request carrying this launch's key (HTTP status; null: none)
 * @param {boolean} o.free        nothing is listening there
 * @returns {"adopt"|"usual"|"other"} use that engine; start ours there; start ours on another port
 */
function enginePlan({ healthy, probe, free }) {
  // an engine that takes our key has no key of its own (BoothSync.command): share it, never a second
  // one on the same projects. One that refuses (403: another launch's leftover, or someone else's)
  // can't be used by this launch's windows at all.
  if (healthy) return probe !== null && probe >= 200 && probe < 300 ? "adopt" : "other";
  return free ? "usual" : "other";
}

const ACTIVE = new Set(["queued", "running"]);
// in the screens' words (ui/src/lib/jobs.ts), as something still going on
const KIND_DOING = {
  import: "Importing footage",
  proxy: "Making previews",
  sync: "Syncing cameras",
  probe: "Reading footage",
  place: "Checking camera clocks",
  analyze: "Music analysis",
  video: "Checking footage",
  people: "Finding people",
  tracks: "Finding tracks",
};

/**
 * What is still running, from the engine's GET /api/jobs (every project's queued and running jobs, and
 * exports being written): [] when nothing is.
 * @param {{kind: string, status: string, project_id?: string, project_name?: string, title?: string}[]} jobs
 * @returns {string[]} one line per project: "Friday set: Music analysis, Making previews"
 */
function runningWork(jobs) {
  const byProject = new Map(); // project id -> {name, kinds}, in the order the engine listed them
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (!j || !ACTIVE.has(j.status)) continue;
    if (j.export && j.status === "queued") continue; // still in line the next time
    const key = j.project_id || j.project_name || "";
    if (!byProject.has(key)) byProject.set(key, { name: j.project_name, kinds: [] });
    const p = byProject.get(key);
    // the kind's general words ("Making previews", not one line per camera); an export by its own title
    const doing = KIND_DOING[j.kind] || (typeof j.title === "string" && j.title.trim()) || "Working";
    if (!p.kinds.includes(doing)) p.kinds.push(doing);
  }
  return [...byProject.values()].map((p) => `${p.name || "A project"}: ${p.kinds.join(", ")}`);
}

/** The question to ask before quitting (from GET /api/jobs), or null: nothing is running, just quit. `jobs` null: a busy engine didn't answer. */
function quitQuestion(jobs) {
  const buttons = { buttons: ["Keep working", "Quit anyway"], defaultId: 0, cancelId: 0 };
  if (!jobs) return { type: "warning", message: "BoothSync may still be working", detail: "It's too busy to say. Quitting now stops any work under way.", ...buttons };
  const lines = runningWork(jobs);
  if (!lines.length) return null;
  return {
    type: "warning",
    message: "BoothSync is still working",
    detail: `${lines.map((l) => `• ${l}`).join("\n")}\n\nQuitting now stops this work.${jobs.some((j) => j && j.export && ACTIVE.has(j.status)) ? " Exports wait in Jobs, and start again from the beginning." : ""}`,
    ...buttons,
  };
}

/** What to say when the engine ended by itself. What it had saved, and its exports' line, are still there when it starts again. */
const ENGINE_STOPPED = {
  message: "BoothSync stopped working",
  detail: "Your projects are saved. Exports wait in Jobs, and start again from the beginning. Anything else it was working on has to be started again.",
};

/**
 * What to ask when the engine didn't start: {message, detail, buttons, actions}, an action per button. `err.plain`:
 * its message is written for the user; anything else is only in the logs. `runtime`: the small installer, whose engine
 * was downloaded and can be downloaded again (a new copy of the app would find the same damaged one).
 */
function startFailure(err, { runtime = false } = {}) {
  const choices = [["Try Again", "retry"], ...(runtime ? [["Download Its Engine Again", "repair"]] : []), ["Show Logs", "logs"], ["Quit", "quit"]];
  const next = runtime ? "Try again. If that doesn't help, download its engine again." : "Try again. If that doesn't help, restart your Mac.";
  return {
    message: "BoothSync couldn't start",
    detail: `${err?.plain ? err.message : `Its engine didn't start. ${next}`}\n\nYour projects are safe.`,
    buttons: choices.map(([label]) => label),
    actions: choices.map(([, action]) => action),
  };
}

// all the screens need from the Mac: Copy (chapters, a project's folder) and a full-screen preview
const PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

/** May the page at `requester` have `permission`? Only the app's own pages, and only those two. */
function allowPermission(permission, requester, origin) {
  return PERMISSIONS.has(permission) && sameOrigin(requester, origin);
}

/**
 * Where the window opens: where it was left, when that is still on a screen; else the usual size, centred
 * (no x / y).
 * @param {{x: number, y: number, width: number, height: number}|null} saved
 * @param {{x: number, y: number, width: number, height: number}[]} displays  each screen's usable area
 * @param {{width: number, height: number, minWidth: number, minHeight: number}} usual
 */
function windowBounds(saved, displays, usual) {
  const fallback = { width: usual.width, height: usual.height };
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return fallback;
  const width = Math.max(usual.minWidth, Math.round(saved.width));
  const height = Math.max(usual.minHeight, Math.round(saved.height));
  const x = Math.round(saved.x);
  const y = Math.round(saved.y);
  // enough of the title bar on some screen to grab it (a display that was unplugged leaves none)
  const reachable = (displays || []).some((d) => {
    const w = Math.min(x + width, d.x + d.width) - Math.max(x, d.x);
    const h = Math.min(y + 40, d.y + d.height) - Math.max(y, d.y);
    return w >= 120 && h >= 30;
  });
  return reachable ? { x, y, width, height } : fallback;
}

/**
 * Which window a menu choice goes to. A dialog (What's New, Check for Updates, Open Project's folder
 * picker) sits on the window in front, whichever it is (Settings, About, the main one); with none in
 * front, on the main window. The screens' own actions (Play, Undo, Go › Drops …) only the main window
 * has: they go there, and it comes forward when another window was in front.
 * @param {"dialog"|"page"} kind
 * @param {object|null} focused  BrowserWindow.getFocusedWindow()
 * @param {object|null} main     the main window
 * @returns {{target: object|null, bringForward: boolean}}
 */
function menuTarget(kind, focused, main) {
  const live = (w) => (w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w : null);
  const f = live(focused);
  const m = live(main);
  if (kind === "dialog") return { target: f || m, bringForward: false };
  return { target: m, bringForward: !!m && f !== m };
}

const RELEASES_HOST = "github.com";
// MultiCut became BoothSync, and its releases repo multicut-releases became boothsync-releases. Both names
// count: the feed's download link keeps the old name (GitHub redirects it) so copies from before the rename,
// which accept only that one, still update.
const RELEASES_PATHS = ["/Aaron-Wickham/multicut-releases/", "/Aaron-Wickham/boothsync-releases/"];

/** Is `url` an https address inside the app's releases on GitHub? The feed and its download must both be. */
function releasesUrl(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return false;
  }
  return u.protocol === "https:" && u.hostname === RELEASES_HOST && u.port === "" && !u.username && !u.password
    && RELEASES_PATHS.some((p) => u.pathname.toLowerCase().startsWith(p.toLowerCase()));
}

/** the kinds of colour file the engine reads (boothsync/media/colour_file.py EXTENSIONS) */
const LOOK_FILES = ["cube", "3dl", "csp", "clf", "look", "png"];

/** Finder's picker for each kind a page may ask for (app:pick): what it says and what it lets you choose. */
const PICK = {
  files: { properties: ["openFile", "multiSelections"], title: "Add camera footage" },
  folder: { properties: ["openDirectory"], title: "Choose a folder" },
  audio: { properties: ["openFile"], title: "Choose the music", filters: [{ name: "Audio", extensions: ["wav", "aif", "aiff", "flac", "mp3", "m4a"] }] },
  sounds: { properties: ["openFile", "multiSelections"], title: "Choose the room sound", filters: [{ name: "Audio", extensions: ["wav", "bwf", "aif", "aiff", "flac", "mp3", "m4a", "aac"] }] },
  tracks: { properties: ["openFile", "openDirectory", "multiSelections"], title: "Choose the tracks you played (or their folder)" },
  locate: { properties: ["openFile", "openDirectory", "multiSelections"], title: "Choose the files, or the folder they are in now" },
  history: {
    properties: ["openFile"],
    title: "Choose your DJ history",
    filters: [{ name: "DJ history (rekordbox, Serato, Traktor, CUE)", extensions: ["xml", "txt", "csv", "nml", "cue"] }],
  },
  colour: { properties: ["openFile"], title: "Choose the color file", filters: [{ name: "Color file", extensions: LOOK_FILES }] },
  image: { properties: ["openFile"], title: "Choose the watermark", filters: [{ name: "PNG or JPEG", extensions: ["png", "jpg", "jpeg"] }] },
  looks: { properties: ["openFile", "openDirectory", "multiSelections"], title: "Add color files, or a folder of them", filters: [{ name: "Color file", extensions: LOOK_FILES }] },
};

/**
 * What Finder's picker is opened with: the words are its `message`, the line above the files. A picker on a
 * window is a sheet, and a Mac sheet has no title bar, so a `title` alone is never seen.
 */
function pickerOptions(kind, more = {}) {
  const { title, ...opts } = { ...PICK[kind], ...more };
  return { ...opts, title, message: title };
}

/** The screen a page's address is on, for opening it again on a restarted engine; "/" when it isn't one. */
function pageOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" ? u.pathname + u.search : "/";
  } catch {
    return "/";
  }
}

/** What the Clips step shows at an address: "list" (the clips' cards), "clip" (one open), null anywhere else. */
function clipsPage(url) {
  const m = /^\/p\/[^/]+\/clips(\/[^/]+)?\/?$/.exec(pageOf(url).split("?")[0]);
  return m ? (m[1] ? "clip" : "list") : null;
}

/**
 * Where a project's exports are saved, for Show Exports in Finder: its own choice, else the default folder in
 * Settings, else `exports` in the project's folder (as engine export_saving.folder_of).
 * @returns {{path: string, chosen: boolean}} chosen: someone picked it, so it may be on a drive that is away
 */
function exportsFolder(folder, project, defaults) {
  const picked = project?.export_settings?.folder || defaults?.export_folder;
  return picked ? { path: picked, chosen: true } : { path: path.join(folder, "exports"), chosen: false };
}

/** `p`, or the nearest folder above it that is there: a projects folder nobody has saved in yet isn't made, and Show in Finder still shows where it will be. Null for a path that isn't absolute. */
function nearestThere(p, exists) {
  if (typeof p !== "string" || !path.isAbsolute(p)) return null;
  let at = path.resolve(p);
  while (!exists(at) && at !== path.dirname(at)) at = path.dirname(at);
  return at;
}

const NEWS_SHOWN = 8;

/** What's New's text: it is a plain Mac dialog, which grows with its text, so a long list ends with how many more there are. */
function whatsNewText(items) {
  const shown = items.length > NEWS_SHOWN + 1 ? items.slice(0, NEWS_SHOWN) : items;
  const rest = items.length - shown.length;
  return [...shown.map((x) => `• ${x}`), ...(rest ? [`${rest} more under All Releases.`] : [])].join("\n\n");
}

module.exports = { pageOf, clipsPage, exportsFolder, nearestThere, PICK, pickerOptions, originOf, sameOrigin, scratchRun, enginePlan, runningWork, quitQuestion, ENGINE_STOPPED, startFailure, allowPermission, windowBounds, menuTarget, releasesUrl, whatsNewText };

// File › Open Project…: Finder's folder picker, then the engine's POST /api/projects/open (the same call
// the Projects home's "Open a project folder" makes), then the window goes to the project through the menu
// action it already answers ("file.open" with the id: ui/src/lib/useAppMenu.ts). No Electron in here
// (test/openproject.test.js): main.js passes the picker, the engine calls and the window in.
"use strict";
const path = require("node:path");

/** One folder, however it was written ("/a/b/", "/a/b"); case-blind, as the Mac's disks usually are. */
function samePlace(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

/**
 * @param {object} o
 * @param {() => Promise<string|null>} o.pickFolder              Finder's picker: the folder, or null when cancelled
 * @param {(pathname: string, body: object) => Promise<{status: number, body: any}|null>} o.post   the engine (null: no answer)
 * @param {(pathname: string) => Promise<any>} o.get             the engine's JSON answer to a GET, or null
 * @param {(id: string, arg?: string) => void} o.send            a menu action to the window
 * @param {(message: string, detail: string) => void} o.showError
 * @returns {Promise<string|null>} the id of the project the window was sent to
 */
async function openProject(o) {
  const folder = await o.pickFolder();
  if (!folder) return null;
  const r = await o.post("/api/projects/open", { folder });
  if (!r) {
    o.showError("Couldn't open that project", "BoothSync's engine isn't answering. Try again in a moment.");
    return null;
  }
  if (r.status === 200 && r.body && typeof r.body.id === "string") {
    o.send("file.open", r.body.id);
    return r.body.id;
  }
  if (r.status === 409 && r.body?.error === "already_open") {
    // it's on the list already: open that one
    const list = await o.get("/api/projects");
    const p = Array.isArray(list) ? list.find((x) => samePlace(x.folder, folder)) : null;
    if (p) {
      o.send("file.open", p.id);
      return p.id;
    }
  }
  const detail = typeof r.body?.detail === "string" && r.body.detail ? r.body.detail : "Couldn't open that folder. Try again.";
  o.showError("Couldn't open that project", detail);
  return null;
}

/** The project's own folder can't be found: moved, renamed, deleted, or its drive is away (as ui/src/screens/ProjectsHome.tsx folderMissing). */
const folderGone = (p) => !!p.offline && !p.sync_summary;

/** Open Recent, from the engine's list: the ten newest projects whose folder is there. */
function recentOf(list) {
  return list
    .filter((p) => !folderGone(p))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 10)
    .map((p) => ({ id: p.id, name: p.name }));
}

/**
 * File › Open Recent: the project, when it is still there; else a line saying what became of it.
 * @param {object} o
 * @param {{id: string, name: string}} o.project
 * @param {(pathname: string) => Promise<any>} o.get   the engine's JSON answer to a GET, or null
 * @param {(id: string, arg?: string) => void} o.send  a menu action to the window
 * @param {(message: string, detail: string) => void} o.showError
 * @returns {Promise<any[]|null>} the engine's list as it is now (Open Recent is made again from it), null when it didn't answer
 */
async function openRecent({ project, get, send, showError }) {
  const list = await get("/api/projects");
  if (!Array.isArray(list)) {
    send("file.open", project.id); // a busy engine: the project's own screen waits for it, or says what is wrong
    return null;
  }
  const p = list.find((x) => x.id === project.id);
  if (!p) showError(`${project.name} isn't in BoothSync any more`, "It was removed from your projects. To bring it back, choose Open Project in the File menu and pick its folder.");
  else if (folderGone(p)) showError(`Couldn't find ${p.name}`, "Its folder was moved or deleted, or its drive isn't connected. All Projects in the File menu can find it again.");
  else send("file.open", p.id);
  return list;
}

module.exports = { openProject, openRecent, recentOf, samePlace };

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

module.exports = { openProject, samePlace };

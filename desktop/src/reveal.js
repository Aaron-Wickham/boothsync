// File › Show Project in Finder and Show Exports in Finder (test/reveal.test.js).
"use strict";
const { exportsFolder } = require("./rules");

/**
 * @param {object} o
 * @param {"project"|"exports"} o.what
 * @param {string} o.id        the project
 * @param {string} o.folder    its folder
 * @param {(pathname: string) => Promise<any>} o.get   the engine's JSON answer to a GET, or null
 * @param {(p: string) => boolean} o.exists
 * @param {(p: string) => void} o.showIn    Finder, with it selected
 * @param {(p: string) => void} o.open      Finder, inside it
 * @param {(folder: string) => void} o.away  the folder the exports are saved in isn't there
 */
async function reveal({ what, id, folder, get, exists, showIn, open, away }) {
  if (what !== "exports") return void showIn(folder);
  const [project, defaults] = await Promise.all([get(`/api/projects/${id}`), get("/api/defaults")]);
  const target = exportsFolder(folder, project, defaults);
  if (exists(target.path)) open(target.path);
  else if (!target.chosen) showIn(folder); // nothing exported yet
  else away(target.path);
}

module.exports = { reveal };

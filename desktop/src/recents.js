// File › Open Recent's projects (test/recents.test.js). The engine has the list, but it takes seconds to start and
// to answer the first time, so the last one is kept in the app's own folder and shown at once. The engine's answer
// takes its place: a project that is gone leaves the menu then.
"use strict";
const fs = require("node:fs");
const { recentOf } = require("./openproject");

/** The list kept from the last launch; [] when there is none, or it can't be read. */
function kept(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(list)) return [];
    return list.filter((p) => typeof p?.id === "string" && typeof p.name === "string").slice(0, 10).map(({ id, name }) => ({ id, name }));
  } catch {
    return [];
  }
}

/**
 * @param {object} o
 * @param {string} o.file                                     where the last list is kept
 * @param {(pathname: string, timeoutMs: number) => Promise<any>} o.get   the engine's JSON answer to a GET, or null
 * @param {() => void} o.changed                              the menu is to be made again
 */
function recentProjects({ file, get, changed }) {
  let list = kept(file);
  let folders = new Map(); // every project's folder by id (Open Recent keeps only the newest ten)

  /** Take the engine's own list of projects. */
  function set(projects) {
    folders = new Map(projects.map((p) => [p.id, p.folder]));
    const next = recentOf(projects);
    if (JSON.stringify(next) !== JSON.stringify(list)) {
      try {
        fs.writeFileSync(file, JSON.stringify(next));
      } catch {
        /* a convenience: the next launch shows an older list for its first seconds */
      }
    }
    list = next;
    changed();
  }

  async function refresh() {
    // the first answer after a launch reads every project's analysis and edit: seconds, on a busy Mac
    const projects = await get("/api/projects", 60_000);
    if (Array.isArray(projects)) set(projects);
  }

  return {
    list: () => list,
    set,
    refresh,
    /** A project's folder, asking the engine when it isn't known; undefined when it isn't one of its projects. */
    async folderOf(id) {
      if (!folders.has(id)) await refresh();
      return folders.get(id);
    },
  };
}

module.exports = { recentProjects };

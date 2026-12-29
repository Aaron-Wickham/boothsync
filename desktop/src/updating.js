// This Mac's own copy runs from a folder the auto-release moves to the new main (scripts/auto-release.sh, part 2).
// While it does, it leaves its process number in desktop/build/.updating there: BoothSync opened meanwhile would run
// half old and half new code, so it waits, then opens again as the new version.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const markOf = (repo) => path.join(repo, "desktop", "build", ".updating");

/** Is an update of `repo` under way? One that was cut off (its process is gone) isn't. */
function updating(repo) {
  try {
    const pid = Number(fs.readFileSync(markOf(repo), "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) return false;
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

module.exports = { markOf, updating };

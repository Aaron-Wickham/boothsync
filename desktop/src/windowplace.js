// Where the main window was left, kept in the app's own folder (test/windowplace.test.js); rules.js windowBounds
// decides whether it can go back there.
"use strict";
const fs = require("node:fs");

function windowPlace(file, { waitMs = 500 } = {}) {
  return {
    saved() {
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        return null;
      }
    },
    /** Keep `w`'s place as it moves. Returns the function that keeps it now (the window is closing). */
    follow(w) {
      let timer = null;
      const save = () => {
        clearTimeout(timer);
        if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
        fs.writeFile(file, JSON.stringify(w.getNormalBounds()), () => {}); // a convenience: a failed save is the usual size next time
      };
      const soon = () => {
        clearTimeout(timer);
        timer = setTimeout(save, waitMs);
      };
      w.on("resize", soon);
      w.on("move", soon);
      return save;
    },
  };
}

module.exports = { windowPlace };

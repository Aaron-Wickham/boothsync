// Quitting stops the engine and its ffmpeg with it, so it asks first when work is running (import, previews, sync,
// analysis…). ⌘Q, the Dock's Quit and closing the main window all come here (test/quitting.test.js).
"use strict";
const { quitQuestion } = require("./rules");

/**
 * @param {object} o
 * @param {() => object|null} o.engine              engine.js's, or null before there is one
 * @param {() => boolean} o.frozen                  it has stopped answering (watchdog.js): it isn't asked
 * @param {() => Promise<any[]|null>} o.jobs        what is under way (GET /api/jobs), null when it doesn't answer
 * @param {(question: object) => Promise<number>} o.ask   on the main window, brought forward: the button's number
 * @param {() => void} o.asking                     about to ask: another question on the window goes away
 * @param {() => void} o.hide                       every window, at once: the engine takes a moment to stop
 * @param {() => void} o.quit                       app.quit()
 */
function quitter({ engine, frozen, jobs, ask, asking, hide, quit }) {
  let going = false; // the app is on its way out: the engine stopping is expected
  let allowed = false; // nothing is running, or the user said to quit anyway
  let stopped = false; // the engine is down (or was never ours): the app may go
  let busy = false; // one question at a time

  async function request() {
    if (busy) return;
    busy = true;
    asking();
    let answering = true; // an engine that doesn't answer isn't waited for
    try {
      if (!allowed) {
        const e = engine();
        const asks = !!e?.ready && !e.shared;
        const list = asks && !frozen() ? await jobs() : null;
        answering = !asks || list !== null;
        const question = asks ? quitQuestion(list) : null;
        if (question && (await ask(question)) !== 1) return; // Keep working
        allowed = true;
      }
      going = true;
      hide();
      const e = engine();
      if (e && !e.shared) await e.stop(answering ? 5000 : 1000);
      stopped = true;
      quit();
    } finally {
      busy = false;
    }
  }

  return {
    going: () => going,
    /** May the main window close without asking? */
    mayClose: () => stopped || allowed,
    /** An engine is up; `shared`, BoothSync.command's: not ours to stop, and its work goes on. */
    engineUp(shared) {
      stopped = shared;
    },
    request,
    /** Quit with no engine to stop. */
    leave() {
      going = allowed = stopped = true;
      quit();
    },
    /** Electron's "before-quit": held back until the question is answered and the engine is down. */
    beforeQuit(e) {
      if (stopped) {
        going = true;
        return;
      }
      e.preventDefault();
      void request();
    },
  };
}

module.exports = { quitter };

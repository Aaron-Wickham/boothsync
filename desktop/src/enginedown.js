// What is asked when the engine ended by itself, or is there but doesn't answer (test/enginedown.test.js).
"use strict";
const { ENGINE_STOPPED } = require("./rules");

/**
 * It ended by itself: "restart" or "quit". Plain words; what the engine printed is in the logs.
 * @param {(question: object) => number} askNow   a dialog that is waited for: the button's number
 */
function askStopped(askNow, showLogs) {
  for (;;) {
    const choice = askNow({ type: "error", ...ENGINE_STOPPED, buttons: ["Restart", "Quit", "Show Logs"], defaultId: 0, cancelId: 0 });
    if (choice !== 2) return choice === 1 ? "quit" : "restart";
    showLogs();
  }
}

/**
 * It is there but stopped answering: whether to wait or restart it. The question goes away by itself when it answers.
 * @param {(question: object) => Promise<number>} o.ask   with an AbortSignal in the question
 */
function frozenQuestion({ ask }) {
  let open = null;
  return {
    /** True when it is to be restarted. `shared`: BoothSync.command's, not ours to restart. */
    async restart(shared) {
      open = new AbortController();
      const { signal } = open;
      const response = await ask({
        type: "warning",
        message: "BoothSync isn't answering",
        detail: `Your projects are saved.${shared ? " It is running from BoothSync.command: if this lasts, restart it there." : " Restarting it stops what it is working on."}`,
        buttons: shared ? ["Wait"] : ["Wait", "Restart"],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      return response === 1 && !signal.aborted;
    },
    putAway: () => open?.abort(),
  };
}

module.exports = { askStopped, frozenQuestion };

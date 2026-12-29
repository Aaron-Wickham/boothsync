// Getting the engine up: the small installer's download, the start itself, and the question after each that fails
// (test/starting.test.js). main.js gives it the starting window, the dialogs and the way out.
"use strict";
const { startFailure } = require("./rules");
const runtime = require("./runtime");

const SLOW_MS = 20_000;

/**
 * @param {object} o
 * @param {string} o.root                      where the runtime packs are kept
 * @param {typeof fetch} o.fetchImpl
 * @param {{show: () => void, say: (text: string, fraction?: number|null, cancel?: boolean) => void}} o.splash
 * @param {(question: object) => Promise<number>} o.ask   a dialog on the window that is up: the button's number
 * @param {() => void} o.showLogs
 * @param {() => boolean} o.quitting           the app is on its way out: nothing more is asked
 * @param {() => void} o.leave                 quit, with no engine to stop
 */
function starting({ root, fetchImpl, splash, ask, showLogs, quitting, leave, slowMs = SLOW_MS, packs = runtime }) {
  /**
   * The small installer's engine (engine.json mode "runtime"): the runtime pack in
   * ~/Library/Application Support/BoothSync/runtime/<key>/, downloaded first when it isn't there (once, and
   * again only when an update changed the engine). A failure says why, plainly, with Try Again. Returns the
   * pack's folder, or null when the user chose Quit.
   */
  async function runtimeReady(manifest) {
    let last = 0;
    for (;;) {
      try {
        const dir = await packs.ensureRuntime(manifest, {
          root,
          fetchImpl,
          onProgress: (p) => {
            const now = Date.now();
            if (p.phase === "download" && now - last < 200) return; // the window needs ~5 updates a second, not one per chunk
            last = now;
            const { text, fraction } = runtime.progressText(p);
            splash.say(text, fraction, p.phase === "download");
          },
        });
        packs.pruneOld(root, manifest.key); // the engine an older version ran on
        splash.say("Starting BoothSync…");
        return dir;
      } catch (err) {
        if (quitting()) return null;
        splash.say("BoothSync couldn't get its engine.");
        const response = await ask({
          type: "warning",
          message: "BoothSync couldn't download its engine",
          detail: runtime.describeFailure(err, manifest),
          buttons: ["Try Again", "Quit"],
          defaultId: 0,
          cancelId: 1,
        });
        if (response !== 0) return null;
        splash.say("Starting BoothSync…");
      }
    }
  }

  /** Start the engine, asking what to do each time it doesn't come up. Its port, or null when the app is quitting. */
  async function startEngine(engine) {
    for (;;) {
      const slow = setTimeout(() => splash.say("Still starting. The first time can take a few minutes."), slowMs);
      try {
        const port = await engine.start();
        return quitting() ? null : port;
      } catch (err) {
        clearTimeout(slow);
        if (quitting() || err.stopped) return null; // quit while it was starting: nothing to report
        if (!(await afterFailedStart(engine, err))) return null;
      } finally {
        clearTimeout(slow);
      }
    }
  }

  /** The question after a start that failed: true to try again, false when the app is quitting. */
  async function afterFailedStart({ cfg }, err) {
    const { actions, ...question } = startFailure(err, { runtime: cfg.mode === "runtime" });
    for (;;) {
      const action = actions[await ask({ type: "warning", ...question, defaultId: 0, cancelId: actions.length - 1 })];
      if (quitting()) return false;
      if (action === "logs") {
        showLogs();
        continue;
      }
      if (action === "repair") {
        splash.show();
        packs.forget(root, cfg.runtime.key);
        cfg.runtimeDir = await runtimeReady(cfg.runtime);
        if (quitting()) return false;
      }
      if (action === "quit" || (cfg.mode === "runtime" && !cfg.runtimeDir)) {
        leave();
        return false;
      }
      splash.say("Starting BoothSync…");
      return true;
    }
  }

  return { runtimeReady, startEngine };
}

module.exports = { starting };

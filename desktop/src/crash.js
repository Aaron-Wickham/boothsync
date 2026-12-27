// A window whose page died, froze or didn't load: what the user sees, and the way back.
const { pageOf } = require("./rules");

const SAFE = "Your project and recordings are safe.";
const STOPPED = "/stopped"; // the app's own screen for it (ui/src/shell/Crash.tsx)

/** The address of that screen, with where the window was and why it went. */
function stoppedUrl(origin, at, why) {
  return `${origin}${STOPPED}?${new URLSearchParams({ from: at, why })}`;
}

/**
 * @param {import("electron").BrowserWindow} w
 * @param {object} o
 * @param {import("electron").Dialog} o.dialog
 * @param {() => string} o.origin the engine's address now
 * @param {() => boolean} o.busy quitting, or the engine is away: another message is up already
 * @param {{ label: string, run: () => void }} o.leave the way out when reloading doesn't help
 */
function watchWindow(w, { dialog, origin, busy, leave }) {
  const page = w.webContents;
  let asking = false; // one question at a time
  let restarting = false; // a frozen page is ended on purpose

  async function ask(message, detail, reload) {
    if (asking) return;
    asking = true;
    try {
      const parent = w.isVisible() ? [w] : []; // a window that never showed can't hold a sheet
      const { response } = await dialog.showMessageBox(...parent, { type: "error", message, detail, buttons: ["Reload", leave.label], defaultId: 0, cancelId: 0 });
      if (w.isDestroyed()) return;
      if (response === 1) leave.run();
      else reload();
    } finally {
      asking = false;
    }
  }

  page.on("render-process-gone", (_e, { reason, exitCode }) => {
    if (restarting || busy() || w.isDestroyed() || reason === "clean-exit") return;
    const at = pageOf(page.getURL());
    // that screen died too: it can't be the one to say so
    if (at.startsWith(STOPPED)) return void ask("BoothSync stopped working", SAFE, () => w.loadURL(`${origin()}/`));
    w.loadURL(stoppedUrl(origin(), at, `The window closed by itself (${reason}, ${exitCode})`));
  });

  page.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
    // -3: another page was asked for meanwhile
    if (!isMainFrame || code === -3 || busy() || w.isDestroyed()) return;
    void ask("BoothSync couldn't load this screen", `${SAFE}\n\n${description || code}`, () => w.loadURL(origin() + pageOf(url)));
  });

  let frozen = null;
  w.on("unresponsive", async () => {
    if (frozen || asking || busy()) return;
    frozen = new AbortController(); // it answers again: the question goes away
    const { signal } = frozen;
    const { response } = await dialog.showMessageBox(w, { type: "warning", message: "BoothSync isn't answering", detail: SAFE, buttons: ["Wait", "Reload"], defaultId: 0, cancelId: 0, signal });
    frozen = null;
    if (response !== 1 || signal.aborted || w.isDestroyed()) return;
    const at = pageOf(page.getURL());
    restarting = true;
    page.once("render-process-gone", () => {
      restarting = false;
      if (!w.isDestroyed()) w.loadURL(origin() + at);
    });
    page.forcefullyCrashRenderer();
  });
  w.on("responsive", () => frozen?.abort());
}

module.exports = { watchWindow, stoppedUrl };

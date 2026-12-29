// Is the engine still answering? One that is stuck shows nothing by itself: the screens just stop. Asked every
// few seconds; after several misses in a row main.js says so, and takes it back when an answer comes
// (test/watchdog.test.js).
"use strict";

/**
 * @param {object} o
 * @param {() => Promise<boolean>} o.answers   does it answer? (true too while there is no engine to ask)
 * @param {() => void} o.onFrozen  it has missed `misses` in a row (said once, until it answers again)
 * @param {() => void} o.onBack    it answers again
 */
function watchEngine({ answers, onFrozen, onBack, everyMs = 3000, misses = 4 }) {
  let missed = 0;
  let timer = null;
  let stopped = false;
  const watch = {
    frozen: false,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
  const next = () => {
    if (stopped) return;
    timer = setTimeout(ask, everyMs);
    timer.unref?.();
  };
  async function ask() {
    const ok = await answers().catch(() => false);
    if (stopped) return;
    missed = ok ? 0 : missed + 1;
    if (watch.frozen && ok) {
      watch.frozen = false;
      onBack();
    } else if (!watch.frozen && missed >= misses) {
      watch.frozen = true;
      onFrozen();
    }
    next();
  }
  next();
  return watch;
}

module.exports = { watchEngine };

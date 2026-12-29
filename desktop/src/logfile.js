// engine.log, kept to a size: the last launches' output, never the whole history (test/logfile.test.js).
"use strict";
const fs = require("node:fs");

const MAX_BYTES = 5 * 1024 * 1024; // past this at a launch, the log becomes engine.log.1 (one kept)

/** Before a launch writes to it: a log past `maxBytes` moves to `<log>.1`, replacing the one before. True when it moved. */
function rotateLog(logPath, maxBytes = MAX_BYTES) {
  try {
    if (fs.statSync(logPath).size <= maxBytes) return false;
    fs.renameSync(logPath, `${logPath}.1`);
    return true;
  } catch {
    return false; // no log yet, or it can't be moved: keep writing to it
  }
}

module.exports = { rotateLog, MAX_BYTES };

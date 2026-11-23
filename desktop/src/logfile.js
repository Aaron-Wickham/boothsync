// engine.log, kept to a size: the last launches' output, never the whole history, and only ever its
// end is read (test/logfile.test.js).
"use strict";
const fs = require("node:fs");

const MAX_BYTES = 5 * 1024 * 1024; // past this at a launch, the log becomes engine.log.1 (one kept)
const TAIL_BYTES = 32 * 1024;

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

/** The log's last `lines` lines, reading only its last `maxBytes` ("" when there is no log). */
function tailLog(logPath, lines = 15, maxBytes = TAIL_BYTES) {
  let fd = null;
  try {
    fd = fs.openSync(logPath, "r");
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, size - length);
    let text = buf.toString("utf8");
    if (length < size) text = text.slice(text.indexOf("\n") + 1); // the first line is cut short: drop it
    return text.trim().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

module.exports = { rotateLog, tailLog, MAX_BYTES };

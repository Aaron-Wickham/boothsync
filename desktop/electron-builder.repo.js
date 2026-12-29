// The copy for this Mac (npm run pack / install-local): package.json's "build", numbered like the shared
// one when the auto-release builds it (BOOTHSYNC_VERSION), so About shows which main it runs.
"use strict";
const base = require("./package.json").build;

module.exports = {
  ...base,
  // the fuses (package.json) are set after Electron was signed, and this copy isn't signed again: macOS wouldn't open it
  electronFuses: { ...base.electronFuses, resetAdHocDarwinSignature: true },
  ...((process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION) ? { extraMetadata: { version: process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION } } : {}),
};

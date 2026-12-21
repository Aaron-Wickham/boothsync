// The copy for this Mac (npm run pack / install-local): package.json's "build", numbered like the shared
// one when the auto-release builds it (BOOTHSYNC_VERSION), so About shows which main it runs.
"use strict";
const base = require("./package.json").build;

module.exports = {
  ...base,
  ...((process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION) ? { extraMetadata: { version: process.env.BOOTHSYNC_VERSION || process.env.MULTICUT_VERSION } } : {}),
};

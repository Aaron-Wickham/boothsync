// node --test test/  (npm test): the release notes shown in both repos and the app's What's New
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { titlesFrom } = require("../scripts/release-notes.js");

test("each merge's first non-empty body line is its pull request's title", () => {
  const merges = ["Never black: hand over\n\nlonger text", "\n  Faster releases  \nmore", ""];
  assert.deepEqual(titlesFrom(merges), ["Never black: hand over", "Faster releases"]);
});

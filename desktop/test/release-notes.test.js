// node --test test/  (npm test): the release notes shown in both repos and the app's What's New
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { itemsFrom, releaseNotesIn, titlesFrom } = require("../scripts/release-notes.js");

test("each merge's first non-empty body line is its pull request's title", () => {
  const merges = ["Never black: hand over\n\nlonger text", "\n  Faster releases  \nmore", ""];
  assert.deepEqual(titlesFrom(merges), ["Never black: hand over", "Faster releases"]);
});

test("a PR's Release note: lines win over its title; \"none\" leaves it out", () => {
  const merges = [
    { subject: "Merge pull request #57 from a/b", body: "Release sync: tech title" },
    { subject: "Merge pull request #56 from a/c", body: "Docs: README" },
    { subject: "Merge pull request #52 from a/d", body: "Never black: hand over" },
  ];
  const bodies = {
    57: "## What\nRelease note: What's New shows what changed in each version.\nrelease note:   Faster updates. ",
    56: "Release note: none",
    52: "No note here",
  };
  assert.deepEqual(itemsFrom(merges, (n) => bodies[n]), [
    "What's New shows what changed in each version.",
    "Faster updates.",
    "Never black: hand over",
  ]);
  assert.equal(releaseNotesIn("Release note: None."), null);
  assert.deepEqual(releaseNotesIn(""), []);
});

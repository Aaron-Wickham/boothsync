// node --test test/  (npm test): the download page's (site/site.js) version line, from latest.json
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { formatSize, metaLine, noteItems, usable } = require("../../site/site.js");

test("the .dmg's size reads as the Finder says it", () => {
  assert.equal(formatSize(556_123_456), "556 MB");
  assert.equal(formatSize(1_234_000_000), "1.2 GB");
  assert.equal(formatSize(200_000), "1 MB");
  assert.equal(formatSize(undefined), "");
  assert.equal(formatSize("x"), "");
});

test("the version line: version, the Mac it needs, the size when the feed has one", () => {
  assert.equal(metaLine({ version: "0.1.0", url: "https://x/a.dmg", size: 556_000_000 }), "Version 0.1.0 · Apple silicon · macOS 13 or later · 556 MB");
  assert.equal(metaLine({ version: "0.1.0", url: "https://x/a.dmg" }), "Version 0.1.0 · Apple silicon · macOS 13 or later");
  assert.equal(metaLine(null), "Apple silicon · macOS 13 or later");
});

test("only a feed with a version and an https download turns the button on", () => {
  assert.ok(usable({ version: "0.1.0", url: "https://example.com/MultiCut-0.1.0-arm64.dmg" }));
  assert.equal(usable({ version: "0.1.0", url: "http://example.com/a.dmg" }), false);
  assert.equal(usable({ url: "https://example.com/a.dmg" }), false);
  assert.equal(usable(null), false);
});

test("the release notes are the feed's items, one per line; else its one-line notes", () => {
  assert.deepEqual(noteItems({ items: ["Never a black screen.", " ", "Faster."], notes: "x" }), ["Never a black screen.", "Faster."]);
  assert.deepEqual(noteItems({ notes: " One line. " }), ["One line."]);
  assert.deepEqual(noteItems({}), []);
});

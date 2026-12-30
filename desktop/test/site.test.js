// node --test test/  (npm test): what the download page (site/site.js) makes of latest.json and the set
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { camTag, clock, nextStep, noteItems, setCaption, setStrip, usable } = require("../../site/site.js");

test("only a feed with a version and an https download turns the button on", () => {
  assert.ok(usable({ version: "0.1.0", url: "https://example.com/BoothSync-0.1.0-arm64.dmg" }));
  assert.equal(usable({ version: "0.1.0", url: "http://example.com/a.dmg" }), false);
  assert.equal(usable({ url: "https://example.com/a.dmg" }), false);
  assert.equal(usable(null), false);
});

test("the release notes are the feed's items, one per line; else its one-line notes", () => {
  assert.deepEqual(noteItems({ items: ["Never a black screen.", " ", "Faster."], notes: "x" }), ["Never a black screen.", "Faster."]);
  assert.deepEqual(noteItems({ notes: " One line. " }), ["One line."]);
  assert.deepEqual(noteItems({}), []);
});

test("the set strip: songs and drops as fractions of the set, a mark every ten minutes", () => {
  const strip = setStrip({ duration: 2000, songs: [{ start: 0, end: 1000, name: "A" }, { start: 1000, end: 2000, name: "B" }], drops: [500, 1500] });
  assert.deepEqual(strip.songs.map((s) => [s.x0, s.x1, s.cls]), [[0, 500, "song-a"], [500, 1000, "song-b"]]);
  assert.deepEqual(strip.drops.map((d) => d.x), [250, 750]);
  assert.deepEqual(strip.ticks.map((t) => t.label), ["0:00", "10:00", "20:00", "30:00"]);
  assert.deepEqual(strip.songs.map((s) => s.title), ["0:00 A", "16:40 B"]);
  assert.equal(setStrip({}), null);
  assert.equal(clock(2024), "33:44");
});

test("a set with no tracklist: its songs are numbered, never \"null\"", () => {
  const strip = setStrip({ duration: 100, songs: [{ start: 0, end: 50, name: null }, { start: 50, end: 100, name: " " }] });
  assert.deepEqual(strip.songs.map((s) => s.title), ["0:00 Song 1", "0:50 Song 2"]);
});

test("the row of steps: arrow keys go round, Home and End jump, other keys do nothing", () => {
  assert.equal(nextStep("ArrowRight", 0, 7), 1);
  assert.equal(nextStep("ArrowRight", 6, 7), 0);
  assert.equal(nextStep("ArrowLeft", 0, 7), 6);
  assert.equal(nextStep("Home", 4, 7), 0);
  assert.equal(nextStep("End", 0, 7), 6);
  assert.equal(nextStep("a", 3, 7), -1);
});

test("a camera's tag: its name and what it films, or nothing to show without a name", () => {
  assert.equal(camTag({ label: "GOPRO 1", role: "Wide" }), "GOPRO 1 / Wide");
  assert.equal(camTag({ label: "GOPRO 1" }), "GOPRO 1");
  assert.equal(camTag({ role: "Wide" }), "");
  assert.equal(camTag(undefined), "");
});

test("the strip's caption comes from the set's own numbers, or stays as written", () => {
  assert.equal(setCaption({ analysis_s: 231, cuts: 356 }), "Each red line is a drop. BoothSync found them from the music alone, in under 4 minutes on an Apple silicon Mac, then made 356 cuts.");
  assert.equal(setCaption({ analysis_s: 231 }), "");
});

test("the page's download buttons use the releases repo's current name; the feed's own link is left alone elsewhere", () => {
  const { downloadUrl } = require("../../site/site.js");
  assert.equal(
    downloadUrl("https://github.com/Aaron-Wickham/multicut-releases/releases/download/v1.0.0/BoothSync-1.0.0-arm64.dmg"),
    "https://github.com/Aaron-Wickham/boothsync-releases/releases/download/v1.0.0/BoothSync-1.0.0-arm64.dmg",
  );
  assert.equal(downloadUrl("https://example.com/multicut-releases/a.dmg"), "https://example.com/multicut-releases/a.dmg");
});

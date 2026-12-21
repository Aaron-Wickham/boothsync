// node --test test/  (npm test): the website as it is published (site/): what a link preview shows, the
// images and their smaller copies, the video's controls, the set strip's words, and what the page promises.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setFacts, stripLabel, videoShouldPlay } = require("../../site/site.js");
const { variantNames } = require("../scripts/site-variants.js");

const SITE = path.join(__dirname, "..", "..", "site");
const URL_ = "https://aaron-wickham.github.io/boothsync-releases/";
const html = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
const attr = (tag, name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(tag) || [])[1];
const meta = (key) => attr((html.match(new RegExp(`<meta (?:property|name)="${key}"[^>]*>`)) || [""])[0], "content");

test("a shared link shows the page's own address, title and image (absolute addresses)", () => {
  assert.equal(meta("og:url"), URL_);
  assert.match(html, new RegExp(`<link rel="canonical" href="${URL_}">`));
  assert.equal(meta("twitter:card"), "summary_large_image");
  for (const key of ["og:image", "twitter:image"]) {
    const image = meta(key);
    assert.ok(image.startsWith(URL_), `${key} is absolute: ${image}`);
    assert.ok(fs.existsSync(path.join(SITE, image.slice(URL_.length))), `${key} points at a file the site has`);
  }
  assert.ok(meta("og:title") && meta("og:description") && meta("twitter:title") && meta("twitter:description"));
});

test("every image the page can ask for is in site/shots, with its size and a description", () => {
  const imgs = html.match(/<img [^>]*>/g) || [];
  assert.ok(imgs.length >= 9);
  const asked = new Set();
  for (const tag of [...imgs, ...(html.match(/<source [^>]*>/g) || [])]) {
    for (const part of (attr(tag, "srcset") || "").split(",")) if (part.trim()) asked.add(part.trim().split(/\s+/)[0]);
    if (attr(tag, "src")) asked.add(attr(tag, "src"));
  }
  asked.add(attr(html.match(/<video [^>]*>/)[0], "poster"));
  asked.add(attr(html.match(/<video [^>]*>/)[0], "src"));
  for (const file of asked) assert.ok(fs.existsSync(path.join(SITE, file)), `${file} is missing from site/`);
  for (const tag of imgs) {
    assert.ok(attr(tag, "width") && attr(tag, "height"), `width and height (no layout jump): ${tag.slice(0, 60)}`);
    assert.ok(attr(tag, "alt"), `alt text: ${tag.slice(0, 60)}`);
    assert.ok(attr(tag, "srcset") && attr(tag, "sizes"), `a smaller copy on offer: ${tag.slice(0, 60)}`);
    assert.equal(attr(tag, "decoding"), "async");
    // only the first image (the hero) loads straight away
    assert.equal(attr(tag, "loading"), tag.includes("fetchpriority") ? undefined : "lazy");
  }
});

test("the smaller copies are the ones the capture makes (scripts/site-variants.js)", () => {
  assert.deepEqual(variantNames("cuts", 2880).map((v) => v.file), ["cuts.webp", "cuts-1440.jpg", "cuts-1440.webp"]);
  assert.deepEqual(variantNames("small", 1440).map((v) => v.file), ["small.webp"], "an image already small gets no smaller copy");
  const shots = [...new Set((html.match(/shots\/(\w+)\.jpg"/g) || []).map((m) => m.slice(6, -5)))].filter((n) => n !== "drop");
  for (const name of shots) for (const v of variantNames(name, 2880)) assert.ok(html.includes(`shots/${v.file}`), `the page offers ${v.file}`);
});

test("the video: nothing fetched or played until asked, a Play/Pause control for everyone", () => {
  const video = html.match(/<video [^>]*>/)[0];
  assert.ok(!/\sautoplay/.test(video), "no autoplay attribute: the page's script starts it only while it is on screen");
  assert.equal(attr(video, "preload"), "none");
  assert.match(video, /\scontrols[\s>]/, "the browser's controls when scripts are off");
  assert.match(html, /<button type="button" class="video-btn" id="playpause">Play<\/button>/);
  assert.match(html, /<button type="button" class="video-btn" id="sound" aria-pressed="false">Sound on<\/button>/);
});

test("the video plays only on screen, and never against the visitor's choice", () => {
  const base = { visible: true, paused: false, reducedMotion: false, started: false };
  assert.equal(videoShouldPlay(base), true);
  assert.equal(videoShouldPlay({ ...base, visible: false }), false, "off screen: paused");
  assert.equal(videoShouldPlay({ ...base, paused: true }), false, "the visitor pressed Pause");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true }), false, "less motion asked for: not by itself");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true, started: true }), true, "…but it plays when they press Play");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true, started: true, visible: false }), false);
});

test("the set strip's words and the facts beside it come from the same set", () => {
  const set = { name: "#020", duration: 3725, songs: new Array(21), drops: new Array(30), bpm: 128 };
  assert.deepEqual(setFacts(set), ["#020", "62:05", "21 songs", "30 drops", "128 BPM"]);
  assert.equal(stripLabel(set), "The set's 21 songs as a strip across its 62 minutes, with its 30 drops marked.");
  // what the page says before its script runs is the committed set, not an older one
  const committed = JSON.parse(fs.readFileSync(path.join(SITE, "shots", "set.json"), "utf8"));
  assert.ok(html.includes(`aria-label="${stripLabel(committed)}"`), "the strip's aria-label matches shots/set.json");
  assert.ok(html.includes(setFacts(committed).map((f) => `<span>${f}</span>`).join("")), "the facts match shots/set.json");
});

test("the page says what is true: the footage stays on the Mac, each update needs Open Anyway once", () => {
  assert.ok(!/That happens once/.test(html), "unsigned builds ask again after every update");
  assert.match(html, /once for every update you install/);
  assert.ok(!/\boffline\b/i.test(html), "the app does go online (updates, models, SoundCloud)");
  assert.match(html, /Your footage and your music never leave your Mac/);
  assert.ok(!/two, three, four cameras/.test(html));
  assert.match(html, /two cameras or more/);
  assert.match(html, /Sets are tested on two/);
});

test("help is one click away, and the page still loads nothing from anywhere else", () => {
  assert.match(html, /<a href="https:\/\/github\.com\/Aaron-Wickham\/boothsync-releases\/issues">Help and feedback<\/a>/);
  assert.match(html, /default-src 'self'; script-src 'self'; style-src 'self'/);
  assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), "no inline scripts");
  assert.ok(!/\sstyle="/.test(html), "no inline styles");
});

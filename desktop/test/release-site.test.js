// node --test test/  (npm test): the website as it is published (site/): what a link preview shows, the
// images and their smaller copies, the video's controls, the set strip's words, and what the page promises.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setCaption, setFacts, stripLabel, videoShouldPlay } = require("../../site/site.js");
const { variantNames } = require("../scripts/site-variants.js");

const SITE = path.join(__dirname, "..", "..", "site");
const URL_ = "https://aaron-wickham.github.io/boothsync-releases/";
const html = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
const css = fs.readFileSync(path.join(SITE, "site.css"), "utf8");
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
  const imgs = (html.match(/<img [^>]*>/g) || []).filter((tag) => !attr(tag, "src").startsWith("brand/"));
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
    // the hero is the video, whose poster loads straight away: every image is below it
    assert.equal(attr(tag, "loading"), "lazy");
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
  assert.ok(html.includes(`id="set-caption">${setCaption(committed)}</p>`), "the caption matches shots/set.json");
});

test("the page says what is true: the footage stays on the Mac, each update needs Open Anyway once", () => {
  assert.ok(!/That happens once/.test(html), "unsigned builds ask again after every update");
  assert.match(html, /once for every update you install/);
  assert.ok(!/\boffline\b/i.test(html), "the app does go online (updates, models, SoundCloud)");
  assert.match(html, /Your footage and your music never leave your Mac/);
  assert.ok(!/two, three, four cameras/.test(html));
  assert.match(html, /two cameras or more/);
  assert.match(html, /Sets are tested on two/);
  assert.match(html, /hasn't been tested inside those apps yet/, "the Resolve / Final Cut file");
});

test("the demo set has a plain title, and nothing on the site names a brand or a set number", () => {
  for (const file of ["index.html", "site.js", "site.css", "shots/set.json", "shots/shots.json"]) {
    const text = fs.readFileSync(path.join(SITE, file), "utf8");
    assert.ok(!/backdrp/i.test(text), `${file} names BACKDRP`);
    assert.ok(!/#0\d\d\b(?![0-9a-f])/i.test(text.replace(/#[0-9a-f]{6}\b/gi, "")), `${file} shows a set number`);
  }
});

test("every download button says it is free, and the header's stays on screen", () => {
  const buttons = [...html.matchAll(/<a [^>]*(?:id="download(?:-2)?"|href="#download-band")[^>]*>(.*?)<\/a>/g)].map((m) => m[1].replace(/<[^>]+>/g, ""));
  assert.equal(buttons.length, 3);
  for (const words of buttons) assert.match(words, /^Download free/);
  assert.match(css, /\.top \{ position: sticky;/);
});

test("installing: three steps in order beside the download, Open Anyway last", () => {
  const list = /<ol class="install">(.*?)<\/ol>/s.exec(html)[1];
  const steps = [...list.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(steps, ["Download the disk image", "Drag BoothSync to Applications", "Choose Open Anyway"]);
  assert.ok(html.indexOf('id="download-2"') < html.indexOf('class="install"'));
});

test("the brand's logos are its own files, white on black, with their size and a name", () => {
  const logos = (html.match(/<img [^>]*src="brand\/[^>]*>/g) || []);
  assert.deepEqual(logos.map((t) => attr(t, "src")), ["brand/lockup-horizontal-white.svg", "brand/wordmark-by-synced-up-white.svg", "brand/synced-up-media-wordmark-white.svg"]);
  for (const tag of logos) {
    assert.ok(attr(tag, "width") && attr(tag, "height") && attr(tag, "alt"));
    assert.match(fs.readFileSync(path.join(SITE, attr(tag, "src")), "utf8"), /fill="#FFFFFF"/);
  }
  const ours = path.join(__dirname, "..", "..", "docs", "brand");
  for (const f of ["lockup-horizontal-white.svg", "wordmark-by-synced-up-white.svg"]) {
    assert.ok(fs.readFileSync(path.join(SITE, "brand", f)).equals(fs.readFileSync(path.join(ours, f))), `${f} is the kit's file, unchanged`);
  }
});

test("only the brand's colours: black, white, two greys, REC red, and see-through black or white", () => {
  const allowed = ["#111111", "#5e5e5e", "#e2e2e2", "#ffffff", "#ff3b30"];
  const rules = css.replace(/\/\*.*?\*\//gs, "");
  for (const hex of rules.match(/#[0-9a-f]{3,8}\b/gi) || []) assert.ok(allowed.includes(hex.toLowerCase()), `${hex} is not a brand colour`);
  for (const fn of rules.match(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([^)]*\)/g) || []) {
    assert.match(fn, /^rgb\((?:255 255 255|17 17 17) \/ [\d.]+\)$/, `${fn} is not black or white`);
  }
  assert.ok(!/gradient\(/.test(rules), "no gradients");
  assert.ok(!/(?:color|background|fill):\s*(?:red|white|black|gr[ae]y)\b/.test(rules), "no named colours");
  assert.ok(!/\s(?:fill|stroke)="(?!none|currentColor)/.test(html), "the page's drawings take their colours from site.css");
});

test("what the page says of the demo set in words matches shots/set.json", () => {
  const set = JSON.parse(fs.readFileSync(path.join(SITE, "shots", "set.json"), "utf8"));
  assert.ok(html.includes(`a ${Math.floor(set.duration / 60)}-minute set`));
  assert.ok(html.includes(`<span class="tag-set">${set.name}</span>`));
});

test("without scripts all seven steps are there to read, in order", () => {
  const steps = [...html.matchAll(/<li class="step" id="step-\w+">\s*<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(steps, ["Import", "Sync", "Drops", "Cuts", "Motion", "Export", "Clips"]);
  assert.match(html, /id="step-tabs" role="tablist"[^>]* hidden>/, "the row of step names needs the script");
});

test("help is one click away, and the page still loads nothing from anywhere else", () => {
  assert.match(html, /<a href="https:\/\/github\.com\/Aaron-Wickham\/boothsync-releases\/issues">Help and feedback<\/a>/);
  assert.match(html, /default-src 'self'; script-src 'self'; style-src 'self'/);
  assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), "no inline scripts");
  assert.ok(!/\sstyle="/.test(html), "no inline styles");
});

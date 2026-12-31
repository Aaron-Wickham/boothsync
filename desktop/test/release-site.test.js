// node --test test/  (npm test): the website as it is published (site/): what a link preview shows, the
// images and their smaller copies, the video's controls, the set strip's words, and what the page promises.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { camTag, deviceNote, setCaption, setFacts, stripLabel, videoShouldPlay } = require("../../site/site.js");
const { variantNames } = require("../scripts/site-variants.js");

const SITE = path.join(__dirname, "..", "..", "site");
const URL_ = "https://aaron-wickham.github.io/boothsync-releases/";
const html = fs.readFileSync(path.join(SITE, "index.html"), "utf8");
const css = fs.readFileSync(path.join(SITE, "site.css"), "utf8");
const shotsJson = JSON.parse(fs.readFileSync(path.join(SITE, "shots", "shots.json"), "utf8")).shots;
const videoTag = (id) => html.match(new RegExp(`<video id="${id}"[^>]*>`))[0];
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

test("the link preview is the brand card: its real size, and its words as the description", () => {
  const card = fs.readFileSync(path.join(SITE, "og.jpg"));
  let at = 2; // the JPEG's own size, from its frame header
  while (card[at + 1] < 0xc0 || card[at + 1] > 0xc2) at += 2 + card.readUInt16BE(at + 2);
  assert.deepEqual([card.readUInt16BE(at + 7), card.readUInt16BE(at + 5)], [1200, 630]);
  for (const key of ["og:image", "twitter:image"]) assert.equal(meta(key), `${URL_}og.jpg`);
  assert.deepEqual([meta("og:image:width"), meta("og:image:height")], ["1200", "630"]);
  for (const key of ["og:image:alt", "twitter:image:alt"]) assert.equal(meta(key), "BoothSync: multicam DJ sets, cut on the beat. Free for Mac, by Synced Up.");
});

test("every image the page can ask for is in site/shots, with its size and a description", () => {
  const imgs = (html.match(/<img [^>]*>/g) || []).filter((tag) => !attr(tag, "src").startsWith("brand/"));
  assert.ok(imgs.length >= 9);
  const asked = new Set();
  for (const tag of [...imgs, ...(html.match(/<source [^>]*>/g) || [])]) {
    for (const part of (attr(tag, "srcset") || "").split(",")) if (part.trim()) asked.add(part.trim().split(/\s+/)[0]);
    if (attr(tag, "src")) asked.add(attr(tag, "src"));
  }
  for (const tag of html.match(/<video [^>]*>/g)) for (const name of ["poster", "src"]) asked.add(attr(tag, name));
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
  const shots = [...new Set((html.match(/<img [^>]*src="shots\/[^"]+"/g) || []).map((m) => /shots\/([^"]+)\.jpg/.exec(m)[1]))];
  for (const name of shots) for (const v of variantNames(name, shotsJson.find((s) => s.name === name).width)) assert.ok(html.includes(`shots/${v.file}`), `the page offers ${v.file}`);
});

test("both videos: nothing fetched or played until asked, a Play/Pause and a Sound control for everyone", () => {
  assert.equal(html.match(/<video /g).length, 2);
  for (const id of ["drop-video", "result-video"]) {
    const video = videoTag(id);
    assert.ok(!/\sautoplay/.test(video), "no autoplay attribute: the page's script decides, by what is on screen");
    assert.equal(attr(video, "preload"), "none");
    assert.match(video, /\scontrols[\s>]/, "the browser's controls when scripts are off");
    assert.match(video, /\splaysinline[\s>]/);
    const shot = shotsJson.find((s) => `shots/${s.file}` === attr(video, "src"));
    assert.equal(attr(video, "poster"), `shots/${shot.poster}`);
    assert.deepEqual([attr(video, "width"), attr(video, "height")], [String(shot.width), String(shot.height)]);
    assert.ok(attr(video, "aria-label"));
  }
  assert.match(html, /<button type="button" class="video-btn" id="playpause">Play<\/button>/);
  assert.match(html, /<button type="button" class="video-btn" id="sound" aria-pressed="false">Sound on<\/button>/);
  assert.match(html, /<button type="button" class="video-btn video-btn-main" id="result-playpause">Play<\/button>/);
  assert.match(html, /<button type="button" class="video-btn" id="result-sound" aria-pressed="true">Sound off<\/button>/);
});

test("a video plays only on screen, one at a time, and never against the visitor's choice", () => {
  const base = { visible: true, paused: false, reducedMotion: false, started: false, waits: false, held: false };
  assert.equal(videoShouldPlay(base), true);
  assert.equal(videoShouldPlay({ ...base, visible: false }), false, "off screen: paused");
  assert.equal(videoShouldPlay({ ...base, paused: true }), false, "the visitor pressed Pause");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true }), false, "less motion asked for: not by itself");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true, started: true }), true, "…but it plays when they press Play");
  assert.equal(videoShouldPlay({ ...base, reducedMotion: true, started: true, visible: false }), false);
  assert.equal(videoShouldPlay({ ...base, held: true, started: true }), false, "another video is playing");
});

test("the finished clip waits for Play, whatever the motion setting", () => {
  const clip = { visible: true, paused: false, reducedMotion: false, started: false, waits: true, held: false };
  assert.equal(videoShouldPlay(clip), false);
  assert.equal(videoShouldPlay({ ...clip, started: true }), true);
  assert.equal(videoShouldPlay({ ...clip, started: true, visible: false }), false);
  assert.equal(videoShouldPlay({ ...clip, reducedMotion: true, started: true }), true);
  assert.ok(html.includes(`These are ${shotsJson.find((s) => s.name === "result").length} seconds of a vertical clip`), "the length matches shots/shots.json");
});

test("the three camera stills are there with their size, description and the tag shots.json gives them", () => {
  for (const n of [1, 2, 3]) {
    const shot = shotsJson.find((s) => s.name === `cam-${n}`);
    const img = html.match(new RegExp(`<img [^>]*src="shots/cam-${n}\\.jpg"[^>]*>`))[0];
    assert.deepEqual([attr(img, "width"), attr(img, "height"), attr(img, "alt")], [String(shot.width), String(shot.height), shot.alt]);
    assert.ok(html.includes(`id="cam-${n}-tag">${camTag(shot)}</figcaption>`), `camera ${n}'s tag before the script runs`);
  }
  assert.equal(new Set([1, 2, 3].map((n) => shotsJson.find((s) => s.name === `cam-${n}`).t)).size, 1, "one moment, as the page says");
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

test("the brand's logos are its own files, white on black and black on white, with their size and a name", () => {
  const logos = (html.match(/<img [^>]*src="brand\/[^>]*>/g) || []);
  assert.deepEqual(logos.map((t) => attr(t, "src")), ["brand/lockup-horizontal-white.svg", "brand/wordmark-black.svg", "brand/wordmark-by-synced-up-white.svg", "brand/synced-up-media-wordmark-white.svg"]);
  for (const tag of logos) {
    assert.ok(attr(tag, "width") && attr(tag, "height") && attr(tag, "alt"));
    assert.match(fs.readFileSync(path.join(SITE, attr(tag, "src")), "utf8"), attr(tag, "src").endsWith("-black.svg") ? /fill="#111111"/ : /fill="#FFFFFF"/);
  }
  const ours = path.join(__dirname, "..", "..", "docs", "brand");
  for (const f of ["lockup-horizontal-white.svg", "wordmark-black.svg", "wordmark-by-synced-up-white.svg"]) {
    assert.ok(fs.readFileSync(path.join(SITE, "brand", f)).equals(fs.readFileSync(path.join(ours, f))), `${f} is the kit's file, unchanged`);
  }
});

test("on a phone the app's pictures stay whole and inside the page's margins", () => {
  for (const [, rule] of css.matchAll(/\.shot(?: img, \.shot video)? \{([^}]*)\}/g)) assert.ok(!/margin|object-fit/.test(rule), `not cut or pulled past the edge: ${rule.trim()}`);
  assert.ok(!/\d{3}vw(?! -)/.test(html), "no picture is asked for wider than the page");
});

test("only the brand's colors: black, white, two greys, REC red, and see-through black or white", () => {
  const allowed = ["#111111", "#5e5e5e", "#e2e2e2", "#ffffff", "#ff3b30"];
  const rules = css.replace(/\/\*.*?\*\//gs, "");
  for (const hex of rules.match(/#[0-9a-f]{3,8}\b/gi) || []) assert.ok(allowed.includes(hex.toLowerCase()), `${hex} is not a brand color`);
  for (const fn of rules.match(/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([^)]*\)/g) || []) {
    assert.match(fn, /^rgb\((?:255 255 255|17 17 17) \/ [\d.]+\)$/, `${fn} is not black or white`);
  }
  assert.ok(!/gradient\(/.test(rules), "no gradients");
  assert.ok(!/(?:color|background|fill):\s*(?:red|white|black|gr[ae]y)\b/.test(rules), "no named colors");
  assert.ok(!/\s(?:fill|stroke)="(?!none|currentColor)/.test(html), "the page's drawings take their colors from site.css");
});

test("what the page says of the demo set in words matches shots/set.json", () => {
  const set = JSON.parse(fs.readFileSync(path.join(SITE, "shots", "set.json"), "utf8"));
  assert.ok(html.includes(`a ${Math.floor(set.duration / 60)}-minute set`));
});

test("without scripts all eight steps are there to read, in order", () => {
  const steps = [...html.matchAll(/<li class="step" id="step-\w+">\s*<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
  assert.deepEqual(steps, ["Import", "Sync", "Drops", "Cuts", "Motion", "Color", "Clips", "Export"]);
  assert.match(html, /id="step-tabs" role="tablist"[^>]* hidden>/, "the row of step names needs the script");
});

test("help is one click away, and the page still loads nothing from anywhere else", () => {
  assert.match(html, /<a href="https:\/\/github\.com\/Aaron-Wickham\/boothsync-releases\/issues">Help and feedback<\/a>/);
  assert.match(html, /default-src 'self'; script-src 'self'; style-src 'self'/);
  assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), "no inline scripts");
  assert.ok(!/\sstyle="/.test(html), "no inline styles");
});

test("the header's links follow the page's order, and each goes somewhere", () => {
  const links = [...html.match(/<nav class="nav".*?<\/nav>/s)[0].matchAll(/href="#([\w-]+)"/g)].map((m) => m[1]);
  const at = links.map((id) => html.search(new RegExp(`<section [^>]*id="${id}"`)));
  assert.ok(at.every((x) => x > 0), "every link has its section");
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
});

test("on a phone the page offers to send itself to the Mac: the app can't run there", () => {
  assert.match(deviceNote("send"), /Send yourself this page/);
  assert.equal(deviceNote("mac"), "");
  assert.match(fs.readFileSync(path.join(SITE, "site.js"), "utf8"), /device === "other" && typeof navigator\.share === "function"/);
});

test("privacy and terms are in the footer, and every link on them to our own pages goes somewhere", () => {
  const footer = fs.readFileSync(path.join(SITE, "index.html"), "utf8").split('<footer class="foot">')[1];
  for (const page of ["privacy.html", "terms.html"]) {
    assert.ok(footer.includes(`href="${page}"`), page);
    const html = fs.readFileSync(path.join(SITE, page), "utf8");
    assert.match(html, /Last updated \w+ \d+, \d{4}\./);
    for (const [, href] of html.matchAll(/href="(?!https:|mailto:)([^"]+)"/g)) assert.ok(fs.existsSync(path.join(SITE, href)), `${page}: ${href}`);
  }
});

test("the privacy page names every service the app's code has an address for", () => {
  const NAMES = {
    "github.com": "GitHub", "huggingface.co": "Hugging Face", "api.acoustid.org": "AcoustID",
    "secure.soundcloud.com": "SoundCloud", "api.soundcloud.com": "SoundCloud", "developers.soundcloud.com": "SoundCloud",
  };
  const root = path.join(__dirname, "..", "..");
  const privacy = fs.readFileSync(path.join(SITE, "privacy.html"), "utf8");
  const found = new Set();
  for (const dir of ["engine/src/boothsync", "desktop/src"])
    for (const f of fs.readdirSync(path.join(root, dir), { recursive: true }))
      if (/\.(py|js)$/.test(f))
        for (const [, host] of fs.readFileSync(path.join(root, dir, f), "utf8").matchAll(/["'`]https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/g)) found.add(host);
  assert.ok(found.has("api.acoustid.org") && found.has("huggingface.co"), [...found].join(", "));
  for (const host of found) assert.ok(NAMES[host] && privacy.includes(NAMES[host]), `${host} is not on the privacy page`);
});

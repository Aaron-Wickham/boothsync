// node --test test/  (npm test): the finished clip and the camera stills the website capture makes
// (scripts/capture-result.js, used by scripts/capture-site.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TILE, tileClips, tileMoments, blurOf, clearest, RESULT, HIDE_JOBS_CSS, bestClip, resultWindow, videoRate, resultArgs, posterArgs, waitForJob, unsavedOps, needColour, previewsLinked, previewLut, momentOf, stillArgs, roleLabel, stillAlt } = require("../scripts/capture-result.js");
const { fullSize } = require("../scripts/site-variants.js");

test("the best clip is the best ranked one that can be saved", () => {
  const clip = (id, more) => ({ id, start: 0, in_range: true, stale: false, rank: null, ...more });
  assert.equal(bestClip([clip("a", { rank: 3 }), clip("b", { rank: 1, stale: true }), clip("c", { rank: 2 }), clip("d", { rank: 1, in_range: false })]).id, "c");
  assert.equal(bestClip([clip("late", { start: 9 }), clip("early", { start: 2 })]).id, "early", "without ranks: the first in the set");
  assert.equal(bestClip([]), null);
});

test("a long clip is cut to 30 s with its drop in it, faded only where it is cut", () => {
  assert.deepEqual(resultWindow({ start: 100, drop_t: 107 }, 28), { from: 0, length: 28, drop: 7, fadeIn: 0, fadeOut: 0 });
  assert.deepEqual(resultWindow({ start: 100, drop_t: 107 }, 45), { from: 0, length: 30, drop: 7, fadeIn: 0, fadeOut: 0.5 });
  assert.deepEqual(resultWindow({ start: 100, drop_t: 115 }, 45), { from: 3, length: 30, drop: 12, fadeIn: 0.5, fadeOut: 0.5 });
  assert.deepEqual(resultWindow({ start: 100, drop_t: 140 }, 45), { from: 15, length: 30, drop: 25, fadeIn: 0.5, fadeOut: 0 }, "a drop near the end: the clip's own end stays");
  assert.equal(resultWindow({ start: 100, drop_t: null }, 45).drop, null);
});

test("the web copy stays under 8 MB, 720 wide, with nothing of the source's own tags", () => {
  assert.ok((videoRate(30) + RESULT.audioK) * 30 / 8 < 8000);
  assert.equal(videoRate(5), RESULT.maxK, "a short clip isn't given more than it can use");
  const cut = resultArgs("in.mp4", resultWindow({ start: 0, drop_t: 15 }, 45), "out.mp4").join(" ");
  assert.match(cut, /-vf scale=720:1280:flags=lanczos,fade=t=in:st=0:d=0\.5,fade=t=out:st=29\.500:d=0\.5,format=yuv420p/);
  assert.match(cut, /-af afade=t=in:st=0:d=0\.5,afade=t=out:st=29\.500:d=0\.5/);
  assert.match(cut, /-map_metadata -1 .*-movflags \+faststart out\.mp4$/);
  const whole = resultArgs("in.mp4", resultWindow({ start: 0, drop_t: 7 }, 20), "out.mp4").join(" ");
  assert.ok(!/fade/.test(whole), "a clip shown whole keeps its own fade out");
  assert.match(posterArgs("in.mp4", { from: 3, length: 30, drop: 12 }, "p.jpg").join(" "), /-ss 15\.400 /);
});

test("the capture waits for the clip's own job, and says why it failed", async () => {
  let t = 0;
  const opts = { wait: async (ms) => { t += ms; }, now: () => t, timeoutMs: 10_000 };
  const answers = [new Error("busy"), [], [{ id: "other", status: "failed" }, { id: "x", status: "running" }], [{ id: "x", status: "done" }]];
  let i = 0;
  const get = async () => { const a = answers[i++]; if (a instanceof Error) throw a; return a; };
  assert.equal((await waitForJob(get, "x", opts)).status, "done");
  await assert.rejects(waitForJob(async () => [{ id: "x", status: "failed", error_code: "disk_full" }], "x", opts), /failed: disk_full/);
  await assert.rejects(waitForJob(async () => [{ id: "x", status: "running" }], "x", opts), /wasn't done after 10 s/);
});

test("the saved clip is marked not saved again, and every other clip stays", () => {
  const bank = [{ id: "a", last_export: null }, { id: "b", last_export: { path: "x.mp4" }, fade_out_s: 2 }, { id: "c", last_export: { path: "y.mp4" } }];
  assert.deepEqual(unsavedOps(bank, "b"), [{ op: "remove", id: "b" }, { op: "restore", clips: [bank[0], { id: "b", last_export: null, fade_out_s: 2 }, bank[2]] }]);
});

test("a moment of the set is found in each camera's own files", () => {
  const media = (p, s, profile = "standard") => ({ path: p, duration_s: s, color_profile: profile });
  const cam = { recordings: [
    { id: "a", duration_s: 200, proxy_path: "a.p.mp4", media: [media("a1", 100), media("a2", 100)] },
    { id: "b", duration_s: 50, proxy_path: "b.p.mp4", media: [media("b1", 50, "dlog_m")] },
  ] };
  const sync = { a: { offset_s: -20, nudge_s: 5, drift_ppm: 0 }, b: { offset_s: 300 } };
  assert.deepEqual(momentOf(cam, sync, 60), { recording: "a", file: "a1", at: 75, plain: true, preview: "a.p.mp4", previewAt: 75 });
  assert.deepEqual(momentOf(cam, sync, 100), { recording: "a", file: "a2", at: 15, plain: true, preview: "a.p.mp4", previewAt: 115 }, "the second file of a split recording");
  assert.deepEqual(momentOf(cam, sync, 310), { recording: "b", file: "b1", at: 10, plain: false, preview: "b.p.mp4", previewAt: 10 }, "log footage needs its color");
  assert.equal(momentOf(cam, sync, 250), null, "not filming then");
  assert.equal(momentOf(cam, {}, 60), null, "not in time with the music yet");
  const drift = momentOf({ recordings: [{ id: "a", duration_s: 2000, media: [media("a1", 2000)] }] }, { a: { offset_s: 0, drift_ppm: 100 } }, 1000);
  assert.ok(Math.abs(drift.at - 999.9) < 0.001);
  assert.match(stillArgs("a1", 75, "o.png").join(" "), /-ss 75\.000 -i a1 .*crop=1920:1080 o\.png$/);
  assert.ok(stillArgs("a1", 75, "o.png", "/x/it's.cube").includes("scale=1920:1080:force_original_aspect_ratio=increase:flags=lanczos,crop=1920:1080,lut3d=file='/x/it\\'s.cube'"));
});

test("a camera needs its color when it was filmed flat unnoticed, or its previews are older than its color", () => {
  const cam = (camera_id, more) => ({ camera_id, found: null, stale: false, ...more });
  assert.deepEqual(needColour({ cameras: [cam("a"), cam("b", { found: "gp_log" }), cam("c", { stale: true })] }).map((c) => c.camera_id), ["b", "c"]);
  assert.deepEqual(needColour(null), []);
});

test("previews that are links into another project are noticed, its own aren't", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "previews-"));
  const [real, copy] = [path.join(tmp, "real"), path.join(tmp, "copy")];
  for (const d of [path.join(real, "proxies"), copy]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(real, "proxies", "a.mp4"), "x");
  const project = (dir) => ({ cameras: [{ recordings: [{ proxy_path: path.join(dir, "proxies", "a.mp4") }, { proxy_path: null }] }] });
  assert.equal(previewsLinked(project(real)), false, "even where the folders above it are links (macOS's /var)");
  fs.symlinkSync(path.join(real, "proxies"), path.join(copy, "proxies"));
  assert.equal(previewsLinked(project(copy)), true);
  fs.unlinkSync(path.join(copy, "proxies"));
  fs.mkdirSync(path.join(copy, "proxies"));
  fs.symlinkSync(path.join(real, "proxies", "a.mp4"), path.join(copy, "proxies", "a.mp4"));
  assert.equal(previewsLinked(project(copy)), true, "a single linked file too");
  // the colour a preview was made with, from its sidecar
  const proxy = path.join(real, "proxies", "a.mp4");
  assert.equal(previewLut(proxy), null);
  fs.writeFileSync(path.join(tmp, "c.cube"), "x");
  fs.writeFileSync(`${proxy}.json`, JSON.stringify({ lut_path: path.join(tmp, "c.cube") }));
  assert.equal(previewLut(proxy), path.join(tmp, "c.cube"));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a still is described by what the camera films, never by its name", () => {
  assert.equal(roleLabel("dj_face"), "DJ face");
  assert.equal(roleLabel("Balcony"), "Balcony");
  assert.equal(stillAlt(1, "wide"), "Camera 1 at the same moment of the set: a wide view of the DJ and the booth.");
  assert.equal(stillAlt(2, "Someone's phone"), "Camera 2 at the same moment of the set.");
});

test("the hidden job badge is still what the app calls it", () => {
  const button = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "src", "shell", "JobsButton.tsx"), "utf8");
  assert.ok(button.includes(HIDE_JOBS_CSS.match(/^\.([\w-]+)/)[1]));
  const folder = fs.readFileSync(path.join(__dirname, "..", "..", "ui", "src", "components", "ExportFile.tsx"), "utf8");
  assert.ok(HIDE_JOBS_CSS.includes(".folder-line") && folder.includes("folder-line")); // the build Mac's own folder
});

test("making the smaller copies again takes the full-size images, not the copies or the videos' posters", () => {
  assert.deepEqual(fullSize(["cuts.jpg", "cuts-1440.jpg", "cuts.webp", "cam-1.jpg", "cam-1-1440.jpg", "drop.jpg", "result.jpg", "set.json"]), ["cuts.jpg", "cam-1.jpg"]);
});

test("the row of clips: the best ranked that can be saved, each at a clear moment inside it", () => {
  const clip = (id, rank, more = {}) => ({ id, rank, start: 0, end: 30, drop_t: 8, in_range: true, stale: false, ...more });
  const row = tileClips([clip("f", 6), clip("b", 2), clip("late", 1, { stale: true }), clip("a", 1), clip("c", 3), clip("d", 4), clip("e", 5)]);
  assert.deepEqual(row.map((c) => c.id), ["a", "b", "c", "d", "e"]);
  assert.equal(row.length, TILE.count);
  assert.deepEqual(tileMoments(clip("a", 1)), [10, 11, 9, 12, 8.4]);
  assert.ok(tileMoments(clip("a", 1, { drop_t: 29 })).every((t) => t <= 29.5));
  assert.equal(clearest([{ t: 1, bytes: 41409, blur: 5.37 }, { t: 2, bytes: 34713, blur: 4 }, { t: 3, bytes: 20000, blur: 4 }]).t, 2, "not the blurred one, nor the dark one");
  assert.equal(clearest([{ t: 1, bytes: 38685, blur: 4.38 }, { t: 2, bytes: 36600, blur: 3.97 }]).t, 1, "the first that is clear enough");
  assert.equal(clearest([]), null);
  assert.equal(blurOf("frame:0 pts:0\nlavfi.blur=4.001889\n"), 4.001889);
  assert.equal(blurOf(""), Infinity, "not measured: never picked over one that was");
});

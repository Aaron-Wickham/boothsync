// The website's product images, taken from the real app: each step of a real project, as the app shows it
// now. Run against an engine serving a copy of a project (never the real ~/.boothsync):
//   BOOTHSYNC_HOME=<a copy> BOOTHSYNC_PORT=8799 … uvicorn …            (see scripts/auto-release.sh, demo_engine)
//   npx electron scripts/capture-site.js http://127.0.0.1:8799 <project id> <out folder>
// Writes <out>/<name>.jpg at 2× (sharp on a Retina screen) with the smaller and WebP copies the page's
// srcset asks for (scripts/site-variants.js), <out>/shots.json (each image's size, files and alt text)
// and <out>/set.json (the set strip: its songs and drops). Then what BoothSync makes (capture-result.js):
// cam-<n>.jpg, one moment of the set from every camera, and result.mp4 with its poster result.jpg, the set's
// best clip as Save clip writes it, clip-tile-<n>.jpg, finished frames of its best clips, and clip-follow.jpg,
// one clip's picture on its own screen. The top bar's job badge is hidden in the pictures. The step tours are marked as seen first,
// so none covers the screen. On that copy (only), drops still to check are confirmed and the edit is made
// again if that left it out of date, and a copy with no clips gets one around every drop: the images show
// a finished project, not a to-do banner. A camera filmed flat gets its normal colour too (addColour). Before any of that it waits (up to 10 minutes, saying how it's
// going) until the engine has a current, finished analysis of the set: a fresh engine redoes it when
// BoothSync's analysis changed, and the copy can't be edited meanwhile (scripts/capture-wait.js).
// A capture that fails never holds up the release: auto-release.sh publishes the page with the last images.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { app, BrowserWindow, nativeImage } = require("electron");
const { variantWindow, variantsOf } = require("./site-variants.js");
const { waitForAnalysis, retryOn409, offlineIn, waitForJobs } = require("./capture-wait.js");
const { RESULT, CAM, TILE, tileClips, tileMoments, blurArgs, blurOf, clearest, tileArgs, HIDE_JOBS_CSS, bestClip, resultWindow, resultArgs, posterArgs, waitForJob, unsavedOps, needColour, previewsLinked, previewLut, momentOf, stillArgs, roleLabel, stillAlt } = require("./capture-result.js");

const [base, pid, out] = process.argv.slice(-3);
const W = 1440;
const H = 900;
const SCALE = 2;
const TOURS = ["import", "sync", "drops", "cuts", "motion", "colour", "export", "clips", "t"];
const ANALYSIS_WAIT_MS = Number(process.env.BOOTHSYNC_CAPTURE_WAIT_S || 600) * 1000;
const LIMIT_MS = Number(process.env.BOOTHSYNC_CAPTURE_LIMIT_S || 5400) * 1000; // the whole capture, whatever hangs

/**
 * The shots, in the order the page tells the story. `keys`: keys pressed once the screen has settled
 * (`]` steps the playhead to the next drop). `alt`: what the image shows, for people who can't see it.
 */
const SHOTS = [
  { name: "cuts", path: `/p/${pid}/cuts`, keys: ["]", "]", "]"], alt: "The Cuts step: the program monitor on a drop, the song map, the cut on the beat and where each camera is used on one timeline." },
  { name: "drops", path: `/p/${pid}/drops`, keys: ["]"], alt: "The Drops step: each drop the music analysis found, with a picture of the moment, to hear and answer yes or no." },
  { name: "sync", path: `/p/${pid}/sync`, alt: "The Sync step: every camera recording lined up with the mixer recording, each marked In time." },
  { name: "motion", path: `/p/${pid}/motion`, keys: ["]", "]"], alt: "The Motion step: slow zooms that build into each drop, per camera." },
  { name: "color", path: `/p/${pid}/colour`, keys: ["]", "]", "]"], alt: "The Color step: the picture with its scopes, and light, color wheels and curves for the set, a camera, a section or one cut." },
  { name: "export", path: `/p/${pid}/export`, alt: "The Export step: the set's start and end, sound, color and YouTube chapters, with the export buttons under them." },
  { name: "clips", path: `/p/${pid}/clips`, alt: "The Clips step: vertical clips for socials around the drops." },
  { name: "import", path: `/p/${pid}/import`, alt: "The Import step: the mixer recording and each camera's files from the set folder." },
  { name: "clip", path: `/p/${pid}/clips/{clip}`, keys: ["]"], alt: "A vertical 9:16 clip around a drop, framed on the DJ, as it goes to Instagram or TikTok." },
  // the video: the program monitor playing through a drop, with the mixer's sound (recordDrop)
  { name: "drop", video: true, path: `/p/${pid}/cuts` },
  // last: P switches the monitor to Cameras, and the app remembers it
  { name: "cameras", path: `/p/${pid}/cuts`, keys: ["]", "]", "]", "P"], alt: "Every camera side by side on the same moment of the set, lined up to the mixer recording." },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** In the page (same origin as the engine): confirm the drops still to check, then remake a stale edit. */
const PREPARE = (pid) => `(async () => {
  const api = "/api/projects/${pid}";
  const json = (r) => r.ok ? r.json() : Promise.reject(new Error(r.status + " " + r.url));
  const a0 = await fetch(api + "/analysis").then(json);
  const a = a0.analysis || a0;
  const open = (a.drops || []).filter((d) => d.visible && !d.dismissed && !d.confirmed).map((d) => ({ op: "confirm_drop", t: d.t }));
  if (open.length) await fetch(api + "/analysis/overrides", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops: open }) }).then(json);
  let edit = await fetch(api + "/edit").then(json);
  if (edit.status === "stale" || edit.status === "none")
    edit = await fetch(api + "/edit/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keep_seed: true }) }).then(json);
  // a clip around every drop, when the copy has none yet: the Clips images need some
  const c0 = await fetch(api + "/clips").then(json);
  let made = 0;
  if (!(Array.isArray(c0) ? c0 : c0.clips || []).length) {
    const adds = (a.drops || []).filter((d) => d.visible && !d.dismissed).map((d) => ({ op: "add_drop", t: d.t }));
    if (adds.length) await fetch(api + "/clips", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ops: adds }) }).then(json);
    made = adds.length;
  }
  // a clip whose cuts went out of date (it was saved or opened by an earlier capture) is cut again
  const c1 = await fetch(api + "/clips").then(json);
  const stale = c1.clips.filter((c) => c.stale && c.in_range);
  for (const c of stale) await fetch(api + "/clips/" + c.id + "/edit/generate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ keep_seed: true }) }).then(json);
  return { confirmed: open.length, edit: edit.status, clips: made, recut: stale.length };
})()`;

/** The set strip's data, from the same project: its length, songs and the drops the edit is built on. */
const SET = (pid) => `fetch("/api/projects/${pid}").then((r) => r.json()).then(async (p) => {
  const a0 = await fetch("/api/projects/${pid}/analysis").then((r) => r.json());
  const a = a0.analysis || a0;
  const name = p.name || "";
  const edit = await fetch("/api/projects/${pid}/edit").then((r) => r.json()).catch(() => null);
  const cuts = edit && edit.edit ? edit.edit.shots.length : null;
  return {
    name, duration: a.duration_s, music: a.music_span, bpm: Math.round(a.grid_stats.bpm_median), beats: a.grid_stats.beats,
    drops: (a.drops || []).filter((d) => d.visible && !d.dismissed).map((d) => Math.round(d.t * 100) / 100),
    songs: (a.songs || []).map((s) => ({ start: Math.round(s.start * 100) / 100, end: Math.round(s.end * 100) / 100, name: s.name })),
    analysis_s: Math.round((a.timings || {}).total || 0),
    cuts,
  };
})`;

async function settle(win) {
  // fonts, the engine's answers and the first video frames
  await win.webContents.executeJavaScript("document.fonts ? document.fonts.ready.then(() => true) : true");
  await sleep(3500);
  await win.webContents.executeJavaScript(
    "Promise.all([...document.querySelectorAll('video')].map((v) => v.readyState >= 2 ? 1 : new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); setTimeout(r, 4000); })))",
  );
  // nothing still loading: no placeholder bars, no busy region (the Export panel fills in last)
  await win.webContents.executeJavaScript(
    `new Promise((done) => { const t0 = Date.now(); const look = () => (!document.querySelector('.skeleton, .tl-skeleton, [aria-busy="true"]') || Date.now() - t0 > 20000) ? done(true) : setTimeout(look, 250); look(); })`,
  );
  await sleep(800);
}

/** The job badge ("Jobs done") and the folder an export goes in are hidden on every page this window opens. */
const hideJobs = (win) => win.webContents.on("dom-ready", () => win.webContents.insertCSS(HIDE_JOBS_CSS).catch((e) => console.error("the job badge wasn't hidden:", e.message)));

async function press(win, key) {
  for (const type of ["keyDown", "char", "keyUp"]) win.webContents.sendInputEvent({ type, keyCode: key });
  await sleep(700);
}

const VIDEO = { w: 1440, h: 900, fps: 30, before: 5, length: 12, drop: 2 }; // the 3rd drop: 5 s before it, 12 s long

/**
 * <out>/drop.mp4 (and drop.jpg, its poster on the drop): the app in Program view playing through a real
 * drop, frames piped to ffmpeg as they're painted, then the same stretch of the mixer recording laid under
 * them. `]` steps to the drop, J goes back exactly 5 s, = zooms the timeline in, L plays.
 */
async function recordDrop(set, out) {
  const t = (set.drops || [])[VIDEO.drop] ?? (set.drops || [])[0];
  const master = await fetchJson(`/api/projects/${pid}`).then((p) => p.master_audio && p.master_audio.path);
  if (t === undefined || !master || !fs.existsSync(master)) return console.log("drop.mp4: no drop or no mixer recording; skipped");
  const win = new BrowserWindow({ show: false, width: VIDEO.w, height: VIDEO.h, useContentSize: true, backgroundColor: "#070708",
    webPreferences: { offscreen: true, backgroundThrottling: false } });
  win.webContents.setFrameRate(VIDEO.fps);
  hideJobs(win);
  await win.loadURL(base + `/p/${pid}/cuts`);
  win.webContents.setZoomFactor(1); // the screenshots' 2x zoom is remembered per address: the video is drawn at 1x
  await settle(win);
  // Program view (the Cameras shot leaves the app on Cameras)
  await win.webContents.executeJavaScript(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Program" && b.getAttribute("aria-pressed") !== "true")?.click(); true`);
  for (let i = 0; i <= VIDEO.drop; i++) await press(win, "]");
  await press(win, "J");
  for (let i = 0; i < 4; i++) await press(win, "="); // zoom the timeline in around the playhead: the cuts slide past
  await settle(win);
  const silent = path.join(out, "drop.silent.mp4");
  const ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-use_wallclock_as_timestamps", "1", "-f", "rawvideo",
    "-pix_fmt", "bgra", "-s", `${VIDEO.w}x${VIDEO.h}`, "-i", "-", "-vf", `fps=${VIDEO.fps},format=yuv420p`,
    "-c:v", "h264_videotoolbox", "-b:v", "3500k", "-t", String(VIDEO.length), silent], { stdio: ["pipe", "inherit", "inherit"] });
  // ffmpeg stops by itself after VIDEO.length: wait for that from the start, and drop frames written after it
  const done = new Promise((r) => ff.on("close", r));
  let open = true;
  ff.stdin.on("error", () => { open = false; });
  ff.on("close", () => { open = false; });
  const write = (buf) => open && ff.stdin.write(buf);
  let last = null;
  const onPaint = (_e, _dirty, image) => {
    const size = image.getSize();
    if (size.width !== VIDEO.w || size.height !== VIDEO.h) return;
    last = image.toBitmap();
    write(last);
  };
  win.webContents.on("paint", onPaint);
  win.webContents.invalidate();
  await press(win, "L");
  // repaint the last frame while nothing moves, so the clock (wall-clock timestamps) stays even
  const tick = setInterval(() => last && write(last), 1000 / VIDEO.fps);
  await sleep((VIDEO.length + 1) * 1000);
  clearInterval(tick);
  win.webContents.off("paint", onPaint);
  if (open) ff.stdin.end();
  await done;
  win.destroy();
  const start = Math.max(0, t - VIDEO.before);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", silent, "-ss", start.toFixed(3), "-t", String(VIDEO.length),
    "-i", master, "-map", "0:v:0", "-map", "1:a:0", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart",
    path.join(out, "drop.mp4")]);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(VIDEO.before + 0.3), "-i", silent, "-frames:v", "1",
    "-q:v", "3", path.join(out, "drop.jpg")]);
  fs.rmSync(silent, { force: true });
  console.log(`drop.mp4 ${VIDEO.w}×${VIDEO.h}, ${VIDEO.length} s from ${start.toFixed(1)} s`);
  return { name: "drop", file: "drop.mp4", poster: "drop.jpg", width: VIDEO.w, height: VIDEO.h, start, alt: "The app playing through a drop: the program monitor cuts between cameras on the beat and the zoom releases on the drop." };
}

/**
 * <out>/cam-<n>.jpg and its smaller and WebP copies: the set at second `t` from every camera that was filming,
 * from the original files (the app's preview where the original needs a colour conversion). Each goes back as
 * its shots.json entry. All of them or none: a page showing one moment can't miss a camera.
 */
async function cameraStills(encoder, t, out) {
  const p = await fetchJson(`/api/projects/${pid}`);
  const seen = (p.cameras || []).map((cam) => ({ cam, at: momentOf(cam, p.sync, t) })).filter((x) => x.at);
  const made = [];
  const tmp = fs.mkdtempSync(path.join(out, "cams-"));
  try {
    for (const [i, { cam, at }] of seen.entries()) {
      const name = `cam-${i + 1}`;
      const png = path.join(tmp, "frame.png");
      // the original, with the colour its preview was given; the preview itself when that can't be told
      const lut = at.plain ? null : previewLut(at.preview);
      const original = at.file && (at.plain || lut);
      execFileSync("ffmpeg", original ? stillArgs(at.file, at.at, png, lut) : stillArgs(at.preview, at.previewAt, png));
      const bytes = fs.readFileSync(png);
      fs.writeFileSync(path.join(tmp, `${name}.jpg`), nativeImage.createFromBuffer(bytes).toJPEG(86));
      const variants = await variantsOf(encoder, name, bytes, "image/png", CAM.w, tmp);
      made.push({ name, file: `${name}.jpg`, width: CAM.w, height: CAM.h, label: cam.label, role: roleLabel(cam.role), t, alt: stillAlt(i + 1, cam.role),
        variants: variants.map(({ file, width, type }) => ({ file, width, type })) });
      console.log(`${name}.jpg ${CAM.w}×${CAM.h}, ${cam.label} at ${t.toFixed(2)} s${original ? "" : " (from the preview)"}`);
    }
    for (const m of made) for (const f of [m.file, ...m.variants.map((v) => v.file)]) fs.renameSync(path.join(tmp, f), path.join(out, f));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return made;
}

/** A request to the engine that changes something, or whose failure matters; rejects with the engine's words. */
const call = (method, url, body) => win0.webContents.executeJavaScript(`fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)},
  headers: { "content-type": "application/json" }, body: ${body === undefined ? "undefined" : JSON.stringify(JSON.stringify(body))} })
  .then(async (r) => r.ok ? r.json() : Promise.reject(new Error(r.status + " " + r.url + " " + (await r.text()).slice(0, 300))))`);

/**
 * Every camera filmed flat (log) gets its normal colour, as the Import screen's "Add its colour" does it, and
 * its previews are waited for (made again once per copy: minutes for a long 5K recording). Never on a copy whose
 * previews are links into the project it was made from.
 */
async function addColour() {
  const api = `/api/projects/${pid}`;
  const flat = needColour(await call("GET", `${api}/colour`));
  if (!flat.length) return;
  if (previewsLinked(await call("GET", api))) {
    throw new Error("this demo copy's previews are links into the project it was made from, and adding color would remake them there. Make the copy again (setup-auto-release.sh --demo)");
  }
  console.log(`adding the normal color to ${flat.length} camera${flat.length === 1 ? "" : "s"} filmed flat`);
  for (const c of flat) await call("PUT", `${api}/colour/cameras/${c.camera_id}`, { profile: c.choice });
  await waitForJobs(() => fetchJson(`${api}/jobs`), { timeoutMs: 60 * 60_000 });
  const left = needColour(await call("GET", `${api}/colour`)).length;
  if (left) throw new Error(`${left} of ${flat.length} cameras' previews weren't remade`);
}

/**
 * <out>/result.mp4 (9:16, for the web) and its poster result.jpg: the set's best clip, saved by the engine as
 * Save clip does (POST /export/render) into the copy's own exports folder, then made small. The saved file is
 * removed and the clip marked not saved again, so the next capture's Clips pictures don't call it saved.
 */
async function saveResult(out) {
  const api = `/api/projects/${pid}`;
  const clip = bestClip((await call("GET", `${api}/clips`)).clips);
  if (!clip) return console.log("result.mp4: no clip that can be saved; skipped");
  // never into a folder the project it was copied from saves to
  let { saves } = await call("GET", `${api}/export`);
  if (saves.source === "picked") ({ saves } = await call("PATCH", `${api}/export/settings`, { folder: null }));
  if (saves.source !== "project") throw new Error("the demo copy saves outside its own folder");
  const job = await call("POST", `${api}/export/render`, { clip_id: clip.id });
  await waitForJob(() => fetchJson(`${api}/jobs`), job.id);
  const saved = await call("GET", `${api}/export/render/${job.id}`);
  try {
    const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", saved.path], { encoding: "utf8" }));
    const win = resultWindow(clip, seconds);
    // beside each other first: the page gets the video and its poster, or neither
    const [mp4, jpg] = [path.join(out, "result.tmp.mp4"), path.join(out, "result.tmp.jpg")];
    try {
      execFileSync("ffmpeg", resultArgs(saved.path, win, mp4));
      execFileSync("ffmpeg", posterArgs(saved.path, win, jpg));
      fs.renameSync(mp4, path.join(out, "result.mp4"));
      fs.renameSync(jpg, path.join(out, "result.jpg"));
    } finally {
      for (const f of [mp4, jpg]) fs.rmSync(f, { force: true });
    }
    const length = Math.round(win.length * 100) / 100;
    const start = Math.round((clip.start + win.from) * 100) / 100;
    console.log(`result.mp4 ${RESULT.w}×${RESULT.h}, ${length} s from ${start} s of the set (the clip is ${seconds.toFixed(1)} s)`);
    return { name: "result", file: "result.mp4", poster: "result.jpg", width: RESULT.w, height: RESULT.h, start, length,
      ...(win.drop === null ? {} : { drop: Math.round(win.drop * 100) / 100 }),
      alt: "A finished vertical clip: the DJ through a drop, cut between the cameras on the beat, with the mixer's sound." };
  } finally {
    fs.rmSync(saved.path, { force: true });
    await call("PATCH", `${api}/clips`, { ops: unsavedOps((await call("GET", api)).clips, clip.id) });
  }
}

/**
 * <out>/clip-tile-<n>.jpg (9:16): the page's row of clips. Each is a finished frame of one of the set's best clips,
 * from the original files, as Save poster writes it into the copy's own exports folder; that file is removed.
 */
async function clipTiles(encoder, out) {
  const api = `/api/projects/${pid}`;
  const { saves } = await call("GET", `${api}/export`);
  if (saves.source !== "project") throw new Error("the demo copy saves outside its own folder");
  const clips = tileClips((await call("GET", `${api}/clips`)).clips);
  if (clips.length < TILE.count) throw new Error(`${clips.length} clips to show, the page has room for ${TILE.count}`);
  const made = [];
  for (const [i, clip] of clips.entries()) {
    const name = `clip-tile-${i + 1}`;
    const tmp = path.join(out, `${name}.tmp.jpg`);
    const tried = [];
    for (const t of tileMoments(clip)) {
      const r = await fetch(`${base}${api}/export/poster?t=${t}&clip_id=${clip.id}`);
      if (!r.ok) continue;
      const jpeg = Buffer.from(await r.arrayBuffer());
      fs.writeFileSync(tmp, jpeg);
      tried.push({ t, bytes: jpeg.length, blur: blurOf(execFileSync("ffmpeg", blurArgs(tmp), { encoding: "utf8" })) });
    }
    fs.rmSync(tmp, { force: true });
    const pick = clearest(tried);
    if (!pick) throw new Error("no picture of a clip");
    let saved = null;
    await call("PATCH", `${api}/clips`, { ops: [{ op: "set_poster", id: clip.id, t: pick.t }] });
    try {
      saved = (await call("POST", `${api}/export/poster`, { clip_id: clip.id, exists: "both" })).path;
      execFileSync("ffmpeg", tileArgs(saved, tmp));
      const variants = await variantsOf(encoder, name, fs.readFileSync(tmp), "image/jpeg", TILE.w, out);
      made.push({ tmp, dest: path.join(out, `${name}.jpg`), meta: { name, file: `${name}.jpg`, width: TILE.w, height: TILE.h, alt: "A vertical clip of the set, framed on the DJ.",
        variants: variants.map(({ file, width, type }) => ({ file, width, type })) } });
    } finally {
      if (saved) fs.rmSync(saved, { force: true });
      await call("PATCH", `${api}/clips`, { ops: [{ op: "set_poster", id: clip.id, t: clip.poster_t ?? null }] });
    }
  }
  for (const m of made) fs.renameSync(m.tmp, m.dest);
  console.log(`clip-tile-1.jpg to clip-tile-${made.length}.jpg ${TILE.w}×${TILE.h}`);
  return made.map((m) => m.meta);
}

/** <out>/clip-follow.jpg: only the clip's own picture on the open clip's screen, with the box that follows the DJ. */
async function followPicture(win, encoder, out) {
  const at = await win.webContents.executeJavaScript(`(() => {
    const w = document.querySelector(".vw-window");
    if (!w || !document.querySelector(".vw-following") || !document.querySelector(".vw-followed")) return null;
    const r = w.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  })()`);
  if (!at) return console.error("clip-follow.jpg not taken: nobody is followed at that moment");
  const whole = Object.fromEntries(Object.entries(at).map(([k, v]) => [k, Math.round(v * SCALE)]));
  const img = await win.webContents.capturePage(whole);
  const { width, height } = img.getSize();
  fs.writeFileSync(path.join(out, "clip-follow.jpg"), img.toJPEG(88));
  const variants = await variantsOf(encoder, "clip-follow", img.toPNG(), "image/png", width, out);
  console.log(`clip-follow.jpg ${width}×${height}`);
  return { name: "clip-follow", file: "clip-follow.jpg", width, height, alt: "One clip in the app. A dashed box tracks the DJ, labeled Following the DJ.",
    variants: variants.map(({ file, width: w, type }) => ({ file, width: w, type })) };
}

let win0 = null;
const fetchJson = (url) => win0.webContents.executeJavaScript(`fetch(${JSON.stringify(url)}).then((r) => r.json())`);

// the graphics chip stays on: the app draws log footage's color, looks and scopes with it (ui/src/lib/liveColour.ts)
setTimeout(() => {
  console.error(`the capture took longer than ${LIMIT_MS / 1000} s: stopped`);
  app.exit(1);
}, LIMIT_MS).unref();
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ show: false, width: W, height: H, useContentSize: true, backgroundColor: "#070708",
    webPreferences: { offscreen: true, backgroundThrottling: false } });
  win.webContents.setZoomFactor(SCALE);
  win.setContentSize(W * SCALE, H * SCALE);
  win0 = win;
  hideJobs(win);
  const meta = [];
  try {
    const encoder = await variantWindow(BrowserWindow);
    await win.loadURL(base + "/");
    await win.webContents.executeJavaScript(`(${JSON.stringify(TOURS)}).forEach((t) => localStorage.setItem("boothsync:tour:" + t, "1")); true`);
    const offline = offlineIn(await fetchJson(`/api/projects/${pid}`));
    if (offline.length) throw new Error(`the demo set isn't all on this Mac (${offline.join(", ")}): no images taken. Connect its drive, or make the demo copy again (setup-auto-release.sh --demo)`);
    const ready = () => waitForAnalysis(() => fetchJson(`/api/projects/${pid}/analysis`), { timeoutMs: ANALYSIS_WAIT_MS });
    await ready();
    try {
      await addColour();
    } catch (e) {
      console.error("color not added:", e.message);
    }
    const prepared = await retryOn409(() => win.webContents.executeJavaScript(PREPARE(pid)), ready);
    console.log("prepared:", JSON.stringify(prepared));
    // opening the project and remaking its edit can start background work: wait it out
    await win.loadURL(base + `/p/${pid}/import`);
    await waitForJobs(() => fetchJson(`/api/projects/${pid}/jobs`));
    const set = await win.webContents.executeJavaScript(SET(pid));
    fs.writeFileSync(path.join(out, "set.json"), JSON.stringify(set, null, 1) + "\n");
    // the clip shot opens the set's second clip (the first is often the set's opening)
    const clips = await win.webContents.executeJavaScript(`fetch("/api/projects/${pid}/clips").then((r) => r.json())`);
    const list = Array.isArray(clips) ? clips : clips.clips || [];
    const clipId = (list[1] || list[0] || {}).id;
    for (const shot of SHOTS) {
      if (shot.video) {
        try {
          const v = await recordDrop(set, out);
          if (v) meta.push(v);
        } catch (e) {
          console.error("drop.mp4 not recorded:", e.message); // the images still go out
        }
        win.webContents.setZoomFactor(SCALE);
        continue;
      }
      if (shot.path.includes("{clip}") && !clipId) continue;
      await win.loadURL(base + shot.path.replace("{clip}", clipId));
      win.webContents.setZoomFactor(SCALE);
      await settle(win);
      // Program view, whatever the last capture left the app on (the Cameras shot switches it with P itself)
      await win.webContents.executeJavaScript(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Program" && b.getAttribute("aria-pressed") !== "true")?.click(); true`);
      await sleep(400);
      for (const k of shot.keys || []) await press(win, k);
      if (shot.keys) await settle(win);
      // pictures without the footage's color must never go out: stop, and the last ones stand
      if (await win.webContents.executeJavaScript(`document.body.innerText.includes("can't show the color")`)) throw new Error("the app couldn't draw color here: no images taken");
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, `${shot.name}.jpg`), img.toJPEG(84));
      const size = img.getSize();
      // the smaller and WebP copies, from the capture itself (not from its JPEG); one that can't be made
      // stops the capture, so the page never gets a set of images that is half new
      const variants = await variantsOf(encoder, shot.name, img.toPNG(), "image/png", size.width, out);
      meta.push({ name: shot.name, file: `${shot.name}.jpg`, width: size.width, height: size.height, alt: shot.alt,
        variants: variants.map(({ file, width, type }) => ({ file, width, type })) });
      if (shot.name === "clip") {
        const f = await followPicture(win, encoder, out);
        if (f) meta.push(f);
      }
      console.log(`${shot.name}.jpg ${size.width}×${size.height} (+ ${variants.map((v) => v.file).join(", ")})`);
    }
    // the set's own pictures and a finished clip: without them the app's images still go out
    const t = (meta.find((m) => m.name === "drop") || {}).start ?? set.drops[0];
    if (t !== undefined) {
      try {
        meta.push(...(await cameraStills(encoder, t, out)));
      } catch (e) {
        console.error("camera stills not taken:", e.message);
      }
    }
    try {
      meta.push(...(await clipTiles(encoder, out)));
    } catch (e) {
      console.error("the row of clips not taken:", e.message);
    }
    try {
      const r = await saveResult(out);
      if (r) meta.push(r);
    } catch (e) {
      console.error("result.mp4 not made:", e.message);
    }
    encoder.destroy();
    fs.writeFileSync(path.join(out, "shots.json"), JSON.stringify({ taken: new Date().toISOString().slice(0, 10), shots: meta }, null, 2) + "\n");
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});

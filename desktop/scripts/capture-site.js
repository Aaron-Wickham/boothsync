// The website's product images, taken from the real app: each step of a real project, as the app shows it
// now. Run against an engine serving a copy of a project (never the real ~/.setcut):
//   SETCUT_HOME=<a copy> SETCUT_PORT=8799 … uvicorn …            (see scripts/auto-release.sh, demo_engine)
//   npx electron scripts/capture-site.js http://127.0.0.1:8799 <project id> <out folder>
// Writes <out>/<name>.jpg at 2× (sharp on a Retina screen), <out>/shots.json (each image's size and alt
// text) and <out>/set.json (the set strip: its songs and drops). The step tours are marked as seen first,
// so none covers the screen. On that copy (only), drops still to check are confirmed and the edit is made
// again if that left it out of date, and a copy with no clips gets one around every drop: the images show
// a finished project, not a to-do banner.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const [base, pid, out] = process.argv.slice(-3);
const W = 1440;
const H = 900;
const SCALE = 2;
const TOURS = ["import", "sync", "drops", "cuts", "motion", "export", "clips", "t"];

/**
 * The shots, in the order the page tells the story. `keys`: keys pressed once the screen has settled
 * (`]` steps the playhead to the next drop). `alt`: what the image shows, for people who can't see it.
 */
const SHOTS = [
  { name: "cuts", path: `/p/${pid}/cuts`, keys: ["]", "]", "]"], alt: "The Cuts step: the program monitor on a drop, the song map, the cut on the beat and both cameras' footage on one timeline." },
  { name: "drops", path: `/p/${pid}/drops`, keys: ["]"], alt: "The Drops step: each drop the music analysis found, with a picture of the moment, to hear and answer yes or no." },
  { name: "sync", path: `/p/${pid}/sync`, alt: "The Sync step: every camera recording lined up with the mixer recording, each marked Synced." },
  { name: "motion", path: `/p/${pid}/motion`, keys: ["]", "]"], alt: "The Motion step: slow zooms that build into each drop, per camera." },
  { name: "export", path: `/p/${pid}/export`, alt: "The Export step: the Premiere Pro project, the crowd mix, matched colour and YouTube chapters." },
  { name: "clips", path: `/p/${pid}/clips`, alt: "The Clips step: vertical clips for socials around the drops." },
  { name: "import", path: `/p/${pid}/import`, alt: "The Import step: the mixer recording and each camera's files from the set folder." },
  { name: "clip", path: `/p/${pid}/clips/{clip}`, keys: ["]"], alt: "A vertical 9:16 clip around a drop, framed on the DJ, as it goes to Instagram or TikTok." },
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
  return { confirmed: open.length, edit: edit.status, clips: made };
})()`;

/** The set strip's data, from the same project: its length, songs and the drops the edit is built on. */
const SET = (pid) => `fetch("/api/projects/${pid}").then((r) => r.json()).then(async (p) => {
  const a0 = await fetch("/api/projects/${pid}/analysis").then((r) => r.json());
  const a = a0.analysis || a0;
  const name = (p.name || "").split(" ")[0];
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
  await sleep(800);
}

async function press(win, key) {
  for (const type of ["keyDown", "char", "keyUp"]) win.webContents.sendInputEvent({ type, keyCode: key });
  await sleep(700);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({ show: false, width: W, height: H, useContentSize: true, backgroundColor: "#070708",
    webPreferences: { offscreen: true, backgroundThrottling: false } });
  win.webContents.setZoomFactor(SCALE);
  win.setContentSize(W * SCALE, H * SCALE);
  const meta = [];
  try {
    await win.loadURL(base + "/");
    await win.webContents.executeJavaScript(`(${JSON.stringify(TOURS)}).forEach((t) => localStorage.setItem("setcut:tour:" + t, "1")); true`);
    console.log("prepared:", JSON.stringify(await win.webContents.executeJavaScript(PREPARE(pid))));
    const set = await win.webContents.executeJavaScript(SET(pid));
    fs.writeFileSync(path.join(out, "set.json"), JSON.stringify(set, null, 1) + "\n");
    // the clip shot opens the set's second clip (the first is often the set's opening)
    const clips = await win.webContents.executeJavaScript(`fetch("/api/projects/${pid}/clips").then((r) => r.json())`);
    const list = Array.isArray(clips) ? clips : clips.clips || [];
    const clipId = (list[1] || list[0] || {}).id;
    for (const shot of SHOTS) {
      if (shot.path.includes("{clip}") && !clipId) continue;
      await win.loadURL(base + shot.path.replace("{clip}", clipId));
      win.webContents.setZoomFactor(SCALE);
      await settle(win);
      for (const k of shot.keys || []) await press(win, k);
      if (shot.keys) await settle(win);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(path.join(out, `${shot.name}.jpg`), img.toJPEG(84));
      const size = img.getSize();
      meta.push({ name: shot.name, file: `${shot.name}.jpg`, width: size.width, height: size.height, alt: shot.alt });
      console.log(`${shot.name}.jpg ${size.width}×${size.height}`);
    }
    fs.writeFileSync(path.join(out, "shots.json"), JSON.stringify({ taken: new Date().toISOString().slice(0, 10), shots: meta }, null, 2) + "\n");
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  }
  app.quit();
});

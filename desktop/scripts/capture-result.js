// What BoothSync makes, for the website, beside the pictures of the app (scripts/capture-site.js):
//   result.mp4, result.jpg   the demo set's best clip, saved by the engine as Save clip does, made small for the web
//   cam-1.jpg, cam-2.jpg …   the same moment of the set from every camera, from the original files
// The choices and the ffmpeg arguments are here, without a browser or an engine: node --test runs them.
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RESULT = { w: 720, h: 1280, maxS: 30, leadS: 12, fadeS: 0.5, bytes: 7_400_000, audioK: 160, maxK: 3500 };
const CAM = { w: 1920, h: 1080 };
/** The page's row of clips: how many, their size, and the moments after a clip's drop to
 * choose its picture from, best guess first: on the drop itself the DJ is moving, two seconds on they have settled. */
const TILE = { count: 5, w: 720, h: 1280, after: [2, 3, 1, 4, 0.4], enough: 0.8 };

/** The top bar's job badge, taken out of the pictures only (webContents.insertCSS). */
const HIDE_JOBS_CSS = ".jobs-btn, .folder-line { display: none !important; }"; // the folder is this Mac's own

/** The clip to show: the best ranked one that can be saved (15 to 60 s, its cuts up to date); null without one. */
function bestClip(clips) {
  const rank = (c) => c.rank ?? Number.MAX_SAFE_INTEGER;
  return (clips || []).filter((c) => c.in_range && !c.stale).sort((a, b) => rank(a) - rank(b) || a.start - b.start)[0] || null;
}

/** The clips in the page's row: the best ranked ones that can be saved, best first. */
function tileClips(clips) {
  const rank = (c) => c.rank ?? Number.MAX_SAFE_INTEGER;
  return (clips || []).filter((c) => c.in_range && !c.stale).sort((a, b) => rank(a) - rank(b) || a.start - b.start).slice(0, TILE.count);
}

/** The moments to try for a clip's picture, all inside it: just after its drop (else its middle). */
const tileMoments = (clip) => TILE.after.map((s) => Math.min(clip.end - 0.5, (clip.drop_t ?? (clip.start + clip.end) / 2) + s));

/** ffmpeg's arguments to measure how blurred the DJ's part of a picture is (it prints lavfi.blur=<n>, more is worse). */
const blurArgs = (src) => ["-hide_banner", "-loglevel", "error", "-i", src, "-vf",
  "crop=iw:ih*0.45:0:ih*0.08,blurdetect=block_width=32:block_height=32:block_pct=40,metadata=print:file=-", "-f", "null", "-"];
const blurOf = (printed) => Number((/lavfi\.blur=([\d.]+)/.exec(printed) || [])[1]) || Infinity;

/**
 * The picture to show: the first that is nearly as clear as the clearest one. Clear is sharp (little blur) and not
 * dark (of one size, a dark picture makes a small JPEG).
 */
const clearest = (shots) => {
  const score = (s) => s.bytes / s.blur ** 2;
  const best = Math.max(...shots.map(score));
  return shots.find((s) => score(s) >= best * TILE.enough) || null;
};

/** ffmpeg's arguments for a clip's picture, from the frame the engine saved at full quality. */
const tileArgs = (src, dest) => ["-hide_banner", "-loglevel", "error", "-y", "-i", src, "-map_metadata", "-1", "-vf", `scale=${TILE.w}:${TILE.h}:flags=lanczos`, "-q:v", "3", dest];

/**
 * Which part of a clip is shown, in seconds of its video: all of it up to maxS, else maxS of it, from the
 * start unless its drop would come later than leadS. `fadeIn` / `fadeOut`: 0 where the clip isn't cut.
 */
function resultWindow(clip, seconds, { maxS, leadS, fadeS } = RESULT) {
  const drop = clip.drop_t == null ? null : Math.max(0, clip.drop_t - clip.start);
  if (seconds <= maxS) return { from: 0, length: seconds, drop, fadeIn: 0, fadeOut: 0 };
  const from = Math.min(Math.max(0, (drop ?? 0) - leadS), seconds - maxS);
  return { from, length: maxS, drop: drop === null ? null : drop - from, fadeIn: from > 0 ? fadeS : 0, fadeOut: from + maxS < seconds - 0.01 ? fadeS : 0 };
}

/** The picture's bit rate (kbit/s) that keeps `length` seconds under RESULT.bytes with its sound. */
const videoRate = (length) => Math.min(RESULT.maxK, Math.floor((RESULT.bytes * 8) / 1000 / length - RESULT.audioK));

/** ffmpeg's arguments for result.mp4 from the saved clip. */
function resultArgs(src, win, dest) {
  const fade = (f, extra) => [
    ...(win.fadeIn ? [`${f}=t=in:st=0:d=${win.fadeIn}`] : []),
    ...(win.fadeOut ? [`${f}=t=out:st=${(win.length - win.fadeOut).toFixed(3)}:d=${win.fadeOut}`] : []),
    ...extra,
  ].join(",");
  const audio = fade("afade", []);
  return ["-hide_banner", "-loglevel", "error", "-y", "-ss", win.from.toFixed(3), "-t", win.length.toFixed(3), "-i", src,
    "-map", "0:v:0", "-map", "0:a:0", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
    "-vf", `scale=${RESULT.w}:${RESULT.h}:flags=lanczos,${fade("fade", ["format=yuv420p"])}`, ...(audio ? ["-af", audio] : []),
    "-c:v", "h264_videotoolbox", "-profile:v", "high", "-b:v", `${videoRate(win.length)}k`, "-c:a", "aac", "-b:a", `${RESULT.audioK}k`, "-ar", "48000",
    "-movflags", "+faststart", dest];
}

/** ffmpeg's arguments for result.jpg: just after the drop (else the middle), from the saved clip at full quality. */
function posterArgs(src, win, dest) {
  const at = win.from + Math.min(win.length - 1, win.drop === null ? win.length / 2 : win.drop + 0.4);
  return ["-hide_banner", "-loglevel", "error", "-y", "-ss", at.toFixed(3), "-i", src, "-frames:v", "1",
    "-vf", `scale=${RESULT.w}:${RESULT.h}:flags=lanczos`, "-q:v", "3", dest];
}

/** Poll the project's jobs until job `id` ended; throws when it failed, was cancelled, or took too long. */
async function waitForJob(getJobs, id, { timeoutMs = 10 * 60_000, pollMs = 1500, wait = sleep, now = Date.now } = {}) {
  const start = now();
  for (;;) {
    const jobs = await getJobs().catch(() => null); // no answer: asked again
    const job = Array.isArray(jobs) ? jobs.find((j) => j.id === id) : null;
    if (job && job.status === "done") return job;
    if (job && (job.status === "failed" || job.status === "cancelled")) throw new Error(`saving the clip ${job.status}: ${job.error_code || job.error || "no detail"}`);
    if (now() - start >= timeoutMs) throw new Error(`saving the clip wasn't done after ${Math.round(timeoutMs / 1000)} s`);
    await wait(pollMs);
  }
}

/**
 * The clip bank with clip `id` not saved yet. `restore` replaces the whole bank, so every clip goes in it, and
 * it leaves a clip that is still there as it is, so that one is removed first (engine clips.py, apply_ops).
 */
const unsavedOps = (clips, id) => [{ op: "remove", id }, { op: "restore", clips: clips.map((c) => (c.id === id ? { ...c, last_export: null } : c)) }];

/** The cameras whose colour isn't in their previews yet (GET /colour): filmed flat and not said so, or previews made before. */
const needColour = (view) => ((view && view.cameras) || []).filter((c) => c.found || c.stale);

/**
 * True when a project's previews (GET /api/projects/<id>) are really in another folder: a demo copy made when
 * they were linked. Remaking one there would write into the project the copy was made from.
 */
function previewsLinked(project) {
  const files = (project.cameras || []).flatMap((c) => c.recordings || []).map((r) => r.proxy_path).filter((f) => f && fs.existsSync(f));
  return files.some((f) => {
    const dir = path.dirname(f);
    return fs.realpathSync(f) !== path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir), path.basename(f));
  });
}

/** The .cube a preview was made with (its sidecar says), so a still from the original gets the same colour; null without one. */
function previewLut(proxy) {
  try {
    const { lut_path: lut } = JSON.parse(fs.readFileSync(`${proxy}.json`, "utf8"));
    return lut && fs.existsSync(lut) ? lut : null;
  } catch {
    return null;
  }
}

/**
 * Where camera `cam` is at second `t` of the set: { recording, file, at, plain, preview, previewAt }, or null when it
 * wasn't filming. A recording's own time is (t - its offset) / its clock's speed (engine sync/service.py), and a
 * recording split over several files goes on from one to the next. `plain` is false where the original needs a
 * colour conversion (log, HDR), which the app's preview file has in it already.
 */
function momentOf(cam, sync, t) {
  for (const rec of cam.recordings || []) {
    const s = (sync || {})[rec.id];
    if (!s) continue;
    const recT = (t - (s.offset_s + (s.nudge_s || 0))) / (1 + (s.drift_ppm || 0) * 1e-6);
    if (recT < 0 || recT >= rec.duration_s - 0.1) continue;
    const media = rec.media || [];
    const plain = (rec.color_override || (media[0] && media[0].color_profile)) === "standard";
    let at = recT;
    let file = null;
    for (const m of media) {
      if (at < m.duration_s) {
        file = m.path;
        break;
      }
      at -= m.duration_s;
    }
    return { recording: rec.id, file, at: file ? at : null, plain, preview: rec.proxy_path, previewAt: recT };
  }
  return null;
}

const escaped = (file) => file.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\\'"); // as the engine writes it (media/proxy.py)

/** ffmpeg's arguments for one camera still, filling 16:9, through `lut` if any; PNG, so the smaller copies aren't made from a JPEG. */
const stillArgs = (file, at, dest, lut = null) => ["-hide_banner", "-loglevel", "error", "-y", "-ss", at.toFixed(3), "-i", file, "-map", "0:v:0", "-frames:v", "1",
  "-vf", `scale=${CAM.w}:${CAM.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${CAM.w}:${CAM.h}${lut ? `,lut3d=file='${escaped(lut)}'` : ""}`, dest];

// as the app names them (ui/src/lib/cameraOptions.ts)
const ROLES = { wide: "Wide", decks: "Decks", dj_face: "DJ face", crowd: "Crowd", booth: "Booth side", behind_dj: "Behind the DJ", other: "Other" };
const VIEWS = { wide: "a wide view of the DJ and the booth", decks: "the decks", dj_face: "facing the DJ", crowd: "the crowd", booth: "from the side of the booth", behind_dj: "from behind the DJ" };
const roleLabel = (role) => ROLES[role] || role;
/** A still's description, by what the camera films (never its name: that can be a person's). */
const stillAlt = (n, role) => `Camera ${n} at the same moment of the set${VIEWS[role] ? `: ${VIEWS[role]}` : ""}.`;

module.exports = { RESULT, CAM, TILE, tileClips, tileMoments, blurArgs, blurOf, clearest, tileArgs, HIDE_JOBS_CSS, bestClip, resultWindow, videoRate, resultArgs, posterArgs, waitForJob, unsavedOps, needColour, previewsLinked, previewLut, momentOf, stillArgs, roleLabel, stillAlt };

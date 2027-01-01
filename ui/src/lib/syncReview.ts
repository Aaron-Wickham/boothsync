import type { Fps, Job, Project, Recording, SyncResult, SyncWindow } from "../api/types";
import { latestJob, runningPct } from "./jobs";
import { placedByClock } from "./reasons";
import { attentionOrder, type DisplayStatus } from "./status";
import { shown } from "./setClock";
import { formatDuration, formatOffset } from "./timecode";
import { toRecording } from "./syncMap";
import { leftText } from "./timeLeft";
import { soundRows } from "./roomSound";

/** Length of the audition / overlay window, seconds of master time. */
export const WINDOW_LEN_S = 4;

const MINUS = "−";
const signed = (n: number, digits: number) => {
  const text = Math.abs(n).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${n < 0 ? MINUS : "+"}${text}`;
};

/** One frame in seconds: den/num. */
export const frameS = (fps: Fps): number => fps.den / fps.num;

/** Frames the drift adds over the whole recording: drift_ppm·1e-6·duration·fps. */
export const driftFrames = (driftPpm: number, durationS: number, fps: Fps): number =>
  driftPpm * 1e-6 * durationS * (fps.num / fps.den);

/** Each window's measured offset minus the fitted line offset_s + rec_t·drift. The nudge is the user's, not the fit's. */
export function residuals(sync: SyncResult): number[] {
  return sync.windows.map((w) => w.offset_s - (sync.offset_s + w.rec_t * sync.drift_ppm * 1e-6));
}

/** Changes only with a new fit (re-run, manual offset), never with a nudge or an accept. */
export function pointKey(sync: SyncResult | undefined): string {
  if (!sync) return "none";
  const w = sync.windows;
  return `${sync.offset_s}|${sync.drift_ppm}|${w.length}|${w[0]?.rec_t ?? ""}|${w[w.length - 1]?.offset_s ?? ""}`;
}

/** Vertical position 0..1 (top..bottom) clamped to ±1 frame; `clamped` says which edge it was pinned to. */
export function residualMark(residual: number, frame: number): { y: number; clamped: -1 | 0 | 1 } {
  const r = residual / frame;
  const clamped = r > 1 + 1e-9 ? 1 : r < -1 - 1e-9 ? -1 : 0;
  return { y: 0.5 - Math.max(-1, Math.min(1, r)) / 2, clamped };
}

/** Index of the first, middle or last window. */
export function jumpPoint(windows: SyncWindow[], where: "first" | "middle" | "last"): number {
  if (!windows.length) return -1;
  return where === "first" ? 0 : where === "last" ? windows.length - 1 : Math.floor(windows.length / 2);
}

/** The next outlier after `from` in `dir`, wrapping; -1 when there is none. */
export function nextOutlier(windows: SyncWindow[], from: number, dir: 1 | -1): number {
  const n = windows.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n;
    if (!windows[i].inlier) return i;
  }
  return -1;
}

/** Index of the lowest-scoring inlier window (where a subtle error hides); lowest score overall when none is an inlier; -1 with none. */
export function defaultCheckPoint(windows: SyncWindow[]): number {
  const pick = (ok: (w: SyncWindow) => boolean) =>
    windows.reduce((best, w, i) => (ok(w) && (best < 0 || w.score < windows[best].score) ? i : best), -1);
  const inlier = pick((w) => w.inlier);
  return inlier >= 0 ? inlier : pick(() => true);
}

export interface TimeWindow {
  start: number;
  end: number;
}

/** The master window of `len` seconds (4 s by default) centred on `masterT`. */
export const windowAround = (masterT: number, len = WINDOW_LEN_S): TimeWindow => ({ start: masterT - len / 2, end: masterT + len / 2 });

/** Overlay zoom levels, seconds of master time. */
export const ZOOMS = [4, 1, 0.25] as const;
export type Zoom = (typeof ZOOMS)[number];

/** Next (dir 1) or previous (dir -1) zoom level, wrapping. */
export function cycleZoom(z: number, dir: 1 | -1): Zoom {
  const i = Math.max(0, ZOOMS.findIndex((x) => x === z));
  return ZOOMS[(i + dir + ZOOMS.length) % ZOOMS.length];
}

/** Frame boundaries (multiples of one frame, master time) inside a window. */
export function frameTicks(win: TimeWindow, fps: Fps): number[] {
  const f = frameS(fps);
  const out: number[] = [];
  for (let n = Math.ceil(win.start / f - 1e-9); n * f <= win.end + 1e-9; n++) out.push(n * f);
  return out;
}

/** Shortest audition: below 1 s the ear can't judge alignment. */
export const MIN_AUDITION_S = 1;

/**
 * Clip ranges for the audition: the master window (at least 1 s, centred on `masterT`) and the
 * same instant in the camera's own time through the CURRENT mapping (offset, nudge, drift). The
 * camera clip has the master clip's length so both loop on the same samples; the engine pads a
 * negative or past-the-end range with silence, so first samples always line up.
 */
export function auditionRanges(sync: SyncResult | null, masterT: number, windowLen: number): { master: TimeWindow; camera: TimeWindow | null } {
  const master = windowAround(masterT, Math.max(MIN_AUDITION_S, windowLen));
  if (!sync) return { master, camera: null };
  const start = toRecording(sync, master.start);
  return { master, camera: { start, end: start + (master.end - master.start) } };
}

/** The master window in recording time, clipped to the recording; null when the camera isn't recording in it. */
export function cameraRange(sync: SyncResult, win: TimeWindow, durationS: number): { recStart: number; recEnd: number } | null {
  const recStart = Math.max(0, toRecording(sync, win.start));
  const recEnd = Math.min(durationS, toRecording(sync, win.end));
  return recEnd > recStart ? { recStart, recEnd } : null;
}

/** Offset (master time at recording start) from a master moment and the same moment in the camera's own time. */
export const offsetFromMarks = (masterMark: number, cameraMark: number): number => masterMark - cameraMark;

// ---- nudge queue -------------------------------------------------------------

export interface NudgeQueueState {
  /** Last result the server confirmed (or what was on screen when the queue started). */
  base: SyncResult | null;
  /** Deltas not yet confirmed; the head is in flight when `inFlight`. */
  pending: number[];
  inFlight: boolean;
  /** Everything confirmed; waiting for the project refetch so the screen does not flicker back. */
  settling: boolean;
  error: string | null;
  /** Deltas lost by the failure, re-queued by Retry. */
  lost: number[];
}

export type NudgeAction =
  | { type: "init" }
  | { type: "enqueue"; delta: number; current: SyncResult }
  | { type: "sent" }
  | { type: "ok"; result: SyncResult }
  | { type: "fail"; error: string }
  | { type: "retry" }
  | { type: "dismiss" }
  | { type: "settled" };

const IDLE: NudgeQueueState = { base: null, pending: [], inFlight: false, settling: false, error: null, lost: [] };

/** Strictly serial, optimistic nudges with rollback to the last confirmed result. */
export function nudgeQueue(state: NudgeQueueState | undefined, action: NudgeAction): NudgeQueueState {
  const s = state ?? IDLE;
  switch (action.type) {
    case "init":
      return IDLE;
    case "enqueue": {
      const fresh = !s.pending.length && !s.inFlight && !s.settling;
      // a second one still waiting its turn takes this one in: a held key is a save or two, not one a repeat. Never the
      // first: it is being sent, or about to be
      const [first, waiting] = s.pending;
      const pending = waiting === undefined ? [...s.pending, action.delta] : [first, Number((waiting + action.delta).toFixed(9))];
      return { ...s, base: fresh ? action.current : s.base, pending, error: null, lost: [] };
    }
    case "sent":
      return { ...s, inFlight: true };
    case "ok": {
      const pending = s.pending.slice(1);
      return { ...s, base: action.result, pending, inFlight: false, settling: pending.length === 0 };
    }
    case "fail":
      // settling: refetch, so the stored result under the queue is current when it lets go
      return { ...s, inFlight: false, settling: true, error: action.error, lost: s.pending, pending: [] };
    case "retry":
      return { ...s, error: null, pending: s.lost, lost: [] };
    case "dismiss":
      // keep showing the last confirmed result until a refetch carries it (no stale pre-nudge frame)
      return { ...s, error: null, lost: [], settling: true };
    case "settled":
      return s.pending.length || s.inFlight ? s : { ...s, settling: false };
  }
}

/** True while the queue's view must win over the project's stored result. */
export const queueBusy = (q: NudgeQueueState | undefined): boolean =>
  !!q && (q.pending.length > 0 || q.inFlight || q.settling || q.error !== null);

/** The base result with every unconfirmed nudge applied. */
export function optimistic(q: NudgeQueueState): SyncResult | null {
  if (!q.base) return null;
  return { ...q.base, nudge_s: q.base.nudge_s + q.pending.reduce((a, b) => a + b, 0) };
}

// ---- table -------------------------------------------------------------------

/** What the row badge shows: a running or failed sync job wins over the stored result. */
export function rowStatus(result: SyncResult | undefined, syncJob: Job | undefined): DisplayStatus {
  if (syncJob?.status === "running" || syncJob?.status === "queued") return "running";
  if (syncJob?.status === "failed") return "failed";
  return result?.status ?? "pending";
}

/** Recording ids, attention first (frozen by the caller: rows never jump under the cursor). */
export function reviewOrder(project: Project, failed: Set<string>): string[] {
  const ids = soundRows(project).flatMap((c) => c.recordings.map((r) => r.id));
  return ids
    .map((id, i) => ({ id, i }))
    .sort((a, b) => attentionOrder(project.sync[a.id], project.sync[b.id], failed.has(a.id), failed.has(b.id)) || a.i - b.i)
    .map((x) => x.id);
}

export interface SummaryCounts {
  manual_required: number;
  needs_review: number;
  failed: number;
  running: number;
  pending: number;
  /** ok and set by hand */
  synced: number;
}

export function summaryCounts(project: Project, jobs: Job[]): SummaryCounts {
  const c: SummaryCounts = { manual_required: 0, needs_review: 0, failed: 0, running: 0, pending: 0, synced: 0 };
  for (const cam of soundRows(project))
    for (const r of cam.recordings) {
      const st = rowStatus(project.sync[r.id], latestJob(jobs, "sync", r.id));
      if (st === "ok" || st === "manual") c.synced++;
      else if (st === "manual_required" || st === "needs_review" || st === "failed" || st === "running" || st === "pending") c[st]++;
    }
  return c;
}

export interface RerunPlan {
  /** recordings that will be re-synced */
  count: number;
  /** of those, how many carry a nudge that will be replaced */
  nudges: number;
  /** set-by-hand recordings, which re-run keeps */
  manualKept: number;
  needsConfirm: boolean;
}

/** Mirrors the engine's resync-all: skips set-by-hand, offline and media-less recordings. */
export function rerunPlan(project: Project): RerunPlan {
  let count = 0;
  let nudges = 0;
  let manualKept = 0;
  for (const cam of soundRows(project))
    for (const r of cam.recordings) {
      const cur = project.sync[r.id];
      if (cur?.status === "manual") {
        manualKept++;
        continue;
      }
      if (!r.media.length || r.offline) continue;
      count++;
      if (cur && Math.abs(cur.nudge_s) > 5e-7) nudges++;
    }
  return { count, nudges, manualKept, needsConfirm: nudges > 0 || manualKept > 0 };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The Sync all again confirm, one short line each: "2 recordings", "1 recording's moves replaced", "1 offset set by hand kept". */
export function rerunConfirmLines(plan: RerunPlan): string[] {
  const lines = [plural(plan.count, "recording", "recordings")];
  if (plan.nudges) lines.push(`${plan.nudges === 1 ? "1 recording's moves" : `${plan.nudges} recordings' moves`} replaced`);
  if (plan.manualKept) lines.push(`${plural(plan.manualKept, "start time set by hand", "start times set by hand")} kept`);
  return lines;
}

/** What a recording behind the soft gate still needs. */
export type GateNeed = "listen" | "offset" | "failed" | "unreachable";
const GATE_NEED: Record<GateNeed, string> = {
  listen: "needs a look",
  offset: "needs lining up",
  failed: "couldn't sync",
  unreachable: "offline",
};

/** "2 cameras still need you"; "recordings" when two of them are the same camera. */
export function continueGateTitle(items: { camera: string }[], rooms = false): string {
  const n = items.length;
  const sameCamera = new Set(items.map((x) => x.camera)).size < n;
  const noun = sameCamera || rooms ? (n === 1 ? "recording" : "recordings") : n === 1 ? "camera" : "cameras";
  return `${n} ${noun} still ${n === 1 ? "needs" : "need"} you`;
}

/** The soft gate's lines, one per recording: "GOPRO 2 · needs a look" ("GOPRO 2 GX010044 · needs lining up" when its camera has more than one recording). */
export function continueGateLines(items: { camera: string; file: string | null; need: GateNeed }[]): string[] {
  return items.map((x) => `${x.camera}${x.file ? ` ${x.file}` : ""} · ${GATE_NEED[x.need]}`);
}

/** Slate for a frame outside the recording, null inside it. */
export function slateText(recT: number, durationS: number): string | null {
  if (recT < 0) return `Camera hadn't started yet (${(-recT).toFixed(1)} s before its first frame)`;
  if (recT > durationS) return `Camera had stopped (${(recT - durationS).toFixed(1)} s after its last frame)`;
  return null;
}

// ---- plain words (Phase 3) -----------------------------------------------------
// Nudge sign: master_t = offset_s + nudge_s + rec_t·k (engine apply_nudge adds to nudge_s; syncMap
// `effective` folds it into the offset). A positive nudge therefore puts the camera's content later
// on the master timeline: the camera plays later. Negative = earlier.

/** "7.3 s" under a minute, "1:04.7" from a minute up; rounded to 0.1 s. */
/** "0.5 s" under ten seconds, where a tenth can be heard; "1:17" past that, "1:15:00" from an hour. */
function howLong(abs: number): string {
  if (abs < 9.95) return `${abs.toFixed(1)} s`;
  return formatDuration(abs);
}

/** Where the camera starts against the music (offset_s < 0: the camera started first). */
export function startsText(at: number): string {
  const offsetS = shown(at);
  // under 0.05 s it would read "0.0 s": say it plainly
  if (Math.abs(offsetS) < 0.05) return "With the music";
  return `${howLong(Math.abs(offsetS))} ${offsetS < 0 ? "before" : "after"} the music`;
}

/** The inspector sentence. */
export const startsSentence = (offsetS: number): string => `This camera starts ${startsText(offsetS).replace(/^With/, "with")}`;

/** A file of the recording has no audio track: the engine can't sync it at all (sync_recording), whichever file it is. */
export const lacksAudioTrack = (rec: Recording): boolean => rec.media.some((m) => !m.has_audio);

/** "Moved 2 frames later." Positive nudge = later (see the sign note above). */
export function movedText(nudgeS: number, fps: Fps): string {
  // under 0.5 ms it would read "Moved 0 ms": not a move worth naming
  if (Math.abs(nudgeS) < 5e-4) return "Not moved yet.";
  const dir = nudgeS > 0 ? "later" : "earlier";
  const f = Math.abs(nudgeS) / frameS(fps);
  if (Math.abs(f - Math.round(f)) < 1e-6) {
    const n = Math.round(f);
    return `Moved ${n} ${n === 1 ? "frame" : "frames"} ${dir}.`;
  }
  return `Moved ${Math.round(Math.abs(nudgeS) * 1000)} ms ${dir}.`;
}

/** "2 frames later" for a sentence outside Details: whole frames, never ms. */
export function movesPhrase(nudgeS: number, fps: Fps): string {
  const dir = nudgeS > 0 ? "later" : "earlier";
  const f = Math.abs(nudgeS) / frameS(fps);
  const n = Math.round(f);
  if (n === 0) return `a little ${dir}`;
  const frames = `${n} ${n === 1 ? "frame" : "frames"} ${dir}`;
  return Math.abs(f - n) < 1e-6 ? frames : `about ${frames}`;
}

/** A place in the music: formatOffset with the unicode minus, as every other signed number on this screen. */
export const offsetText = (offsetS: number): string => formatOffset(shown(offsetS)).replace(/^-/, MINUS);

/** The numbers behind a result, for the Details disclosure. */
export function detailsRows(sync: SyncResult, durationS: number, fps: Fps): [string, string][] {
  const f = Math.abs(driftFrames(sync.drift_ppm, durationS, fps));
  const n = Math.round(f);
  const drift = f < 0.5 ? "None" : `About ${n} ${n === 1 ? "frame" : "frames"} over the whole recording`;
  const inliers = sync.windows.filter((w) => w.inlier).length;
  return [
    ["How sure", `${Math.round(sync.confidence * 100)}%`],
    ["Slip", drift],
    ["Spots checked", `${inliers} of ${sync.windows.length}`],
    ["In numbers", `Start ${offsetText(sync.offset_s)} · moved ${signed(sync.nudge_s * 1000, 0)} ms`],
  ];
}

/** What a camera's row says: one fact in plain words, from the recording that needs you most. */
export interface CameraCheck {
  dot: "ok" | "review" | "failed" | "offline" | "running";
  text: string;
  /** Which of its recordings the row opens. */
  recId: string;
  /** 0 to 100 while it is syncing. */
  progress: number | null;
}

interface CheckInput {
  recording: Recording;
  sync: SyncResult | undefined;
  syncJob: Job | undefined;
}

/** Most urgent first. */
const URGENCY: DisplayStatus[] = ["manual_required", "needs_review", "failed", "running", "pending"];

export function cameraCheck(recs: CheckInput[]): CameraCheck {
  const rank = (r: CheckInput) => {
    const i = URGENCY.indexOf(rowStatus(r.sync, r.syncJob));
    return i < 0 ? URGENCY.length : i;
  };
  const worst = recs.reduce((a, r) => (rank(r) < rank(a) ? r : a), recs[0]);
  const st = rowStatus(worst.sync, worst.syncJob);
  const recId = worst.recording.id;
  const at = (dot: CameraCheck["dot"], text: string, progress: number | null = null): CameraCheck => ({ dot, text, recId, progress });
  if (st === "manual_required") return at("review", lacksAudioTrack(worst.recording) ? "No sound, needs lining up" : "Needs lining up");
  if (st === "needs_review") return at("review", "Not sure about this one");
  if (st === "failed") return at("failed", "Couldn't sync");
  if (st === "running") {
    const live = recs.filter((r) => rowStatus(r.sync, r.syncJob) === "running");
    const pct = (100 * live.reduce((n, r) => n + (r.syncJob?.progress ?? 0), 0)) / live.length;
    return at("running", live.every((r) => r.syncJob?.status === "queued") ? "Waiting to sync" : `Syncing ${runningPct(pct / 100)}%`, pct);
  }
  if (st === "pending") return at("offline", worst.recording.offline ? "File missing" : "Not synced yet");
  // its place is known, but there is nothing to play or export until its drive is back
  if (recs.some((r) => r.recording.offline)) return at("offline", "File missing");
  // every recording placed from the camera's clock alone: said, never a confident green
  if (recs.every((r) => placedByClock(r.sync) && (r.sync?.decision_rev ?? 0) === 0)) return at("offline", "Placed by its clock");
  return at("ok", "In time");
}

/** Counted in cameras: a camera with two recordings is one camera. */
export interface StripInput {
  /** every camera with footage, and every room sound */
  cameras: number;
  /** there is room sound among them: they are counted as recordings */
  rooms?: boolean;
  /** needs a look, lining up by hand, or a failed sync */
  attention: number;
  needsOffset: number;
  /** of `attention`: the sync job failed */
  failed: number;
  running: number;
  /** never synced and reachable by Sync all (see rerunPlan) */
  notSynced: number;
  /** never synced and out of reach (offline, no media): the soft gate, never a block */
  unreachable: number;
  /** in time, but a file of theirs can't be reached: the next step stays open */
  offline?: number;
  noMaster: boolean;
  etaMin: number | null;
}
export interface StripState {
  title: string;
  body: string;
  /** the strip's own action: "continue" (primary once enabled), "sync" (Sync all, primary), "master" (a link to Import), null (no primary) */
  action: "continue" | "sync" | "master" | null;
  /** Continue can be pressed (possibly through the soft gate) */
  enabled: boolean;
  /** why Continue is disabled; "" when it is not */
  reason: string;
}

/**
 * The Sync verdict, one line. No music first; then running or reachable-but-never-synced block the next step
 * whatever else needs attention; attention, running, never-synced, out of reach, all in time.
 */
export function syncStrip(c: StripInput): StripState {
  const cams = (n: number) => c.rooms ? plural(n, "recording", "recordings") : plural(n, "camera", "cameras");
  const eta = c.etaMin == null ? "" : `${leftText(c.etaMin)}.`;
  if (c.noMaster) return { title: "Add the music first", body: c.rooms ? "Everything syncs to it." : "Every camera syncs to it.", action: "master", enabled: true, reason: "" };
  const reason = c.running > 0 ? "Waiting for sync" : c.notSynced > 0 ? `${cams(c.notSynced)} not synced yet.` : "";
  if (c.attention > 0) {
    const look = c.attention - c.needsOffset - c.failed;
    const verb = (n: number, one: string, many: string) => (n === 1 ? one : many);
    const parts: [number, string][] = [
      [c.needsOffset, verb(c.needsOffset, "needs", "need") + " lining up"],
      [look, verb(look, "needs", "need") + " a look"],
      [c.failed, "couldn't sync"],
    ];
    const title = parts
      .filter(([n]) => n > 0)
      .map(([n, words], i) => `${i === 0 ? cams(n) : n} ${words}`)
      .join(", ");
    const how = c.failed > 0 ? "Press Try again on the ones that couldn't sync. Play the others and check." : c.rooms ? "Play each one and check that it matches the music." : "Play each one and check that the picture matches the music.";
    const waiting = c.running > 0 ? ` Syncing ${cams(c.running)}…${eta ? ` ${eta}` : ""}` : c.notSynced > 0 ? ` ${cams(c.notSynced)} not synced yet.` : "";
    return { title, body: how + waiting, action: null, enabled: !reason, reason };
  }
  if (c.running > 0) {
    return { title: `Lining up ${cams(c.running)} with the music…`, body: `${eta ? `${eta} ` : ""}You can check the ones that are done.`, action: "continue", enabled: false, reason };
  }
  if (c.notSynced > 0) return { title: `${cams(c.notSynced)} not synced yet`, body: "Sync all to start.", action: "sync", enabled: false, reason };
  if (c.unreachable > 0) {
    return {
      title: `${cams(c.unreachable)} can't sync`,
      body: `${c.unreachable === 1 ? "Its drive is offline or it has no files." : "Their drives are offline or they have no files."} Reconnect ${c.unreachable === 1 ? "it" : "them"} on Import, or continue without ${c.unreachable === 1 ? "it" : "them"}.`,
      // nothing left to check or sync: the next step (through the soft gate) is the one accent
      action: "continue",
      enabled: true,
      reason: "",
    };
  }
  if (c.offline) {
    const it = c.offline === 1 ? "it" : "them";
    return { title: c.offline === 1 ? `1 ${c.rooms ? "recording has" : "camera has"} files missing` : `${cams(c.offline)} have files missing`, body: `Connect ${c.offline === 1 ? "its drive" : "their drives"}, or continue without ${it}.`, action: "continue", enabled: true, reason: "" };
  }
  const title = c.rooms ? "Everything is in time with the music" : c.cameras === 1 ? "Your camera is in time with the music" : c.cameras === 2 ? "Both cameras are in time with the music" : `All ${c.cameras} cameras are in time with the music`;
  return { title, body: "Next, check where the drops land.", action: "continue", enabled: true, reason: "" };
}

/** The next id after `current` (wrapping) that needs attention; null when no other one does. */
export function nextToReview(order: string[], current: string, attention: Set<string>): string | null {
  const at = order.indexOf(current);
  for (let k = 1; k <= order.length; k++) {
    const id = order[(at + k + order.length) % order.length];
    if (id !== current && attention.has(id)) return id;
  }
  return null;
}

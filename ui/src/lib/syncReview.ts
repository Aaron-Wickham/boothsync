import type { Fps, Job, Project, SyncResult, SyncWindow } from "../api/types";
import { latestJob } from "./jobs";
import { attentionOrder, type DisplayStatus } from "./status";
import { toRecording } from "./syncMap";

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

/** "+38.1 ppm · 1.7 f" (frames carry a sign only when negative, as in the spec). */
export function driftText(driftPpm: number, durationS: number, fps: Fps): string {
  const f = driftFrames(driftPpm, durationS, fps);
  return `${signed(driftPpm, 1)} ppm · ${f < 0 ? signed(f, 1) : Math.abs(f).toFixed(1)} f`;
}

/** "+2 f nudge (+66.7 ms)"; whole frames drop the decimal. */
export function nudgeText(nudgeS: number, fps: Fps): string {
  if (Math.abs(nudgeS) < 5e-7) return "No nudge";
  const f = nudgeS / frameS(fps);
  const whole = Math.abs(f - Math.round(f)) < 1e-6;
  return `${signed(f, whole ? 0 : 1)} f nudge (${signed(nudgeS * 1000, 1)} ms)`;
}

/** Each window's measured offset minus the fitted line offset_s + rec_t·drift. The nudge is the user's, not the fit's. */
export function residuals(sync: SyncResult): number[] {
  return sync.windows.map((w) => w.offset_s - (sync.offset_s + w.rec_t * sync.drift_ppm * 1e-6));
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

/** The 4 s master window centred on `masterT`. */
export const windowAround = (masterT: number): TimeWindow => ({ start: masterT - WINDOW_LEN_S / 2, end: masterT + WINDOW_LEN_S / 2 });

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
      return { ...s, base: fresh ? action.current : s.base, pending: [...s.pending, action.delta], error: null, lost: [] };
    }
    case "sent":
      return { ...s, inFlight: true };
    case "ok": {
      const pending = s.pending.slice(1);
      return { ...s, base: action.result, pending, inFlight: false, settling: pending.length === 0 };
    }
    case "fail":
      return { ...s, inFlight: false, settling: false, error: action.error, lost: s.pending, pending: [] };
    case "retry":
      return { ...s, error: null, pending: s.lost, lost: [] };
    case "dismiss":
      return { ...s, error: null, lost: [] };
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
  const ids = project.cameras.flatMap((c) => c.recordings.map((r) => r.id));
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
  for (const cam of project.cameras)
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
  for (const cam of project.cameras)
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

export function rerunConfirmText(plan: RerunPlan): string {
  const parts = [`Re-run sync for ${plural(plan.count, "recording", "recordings")}?`];
  if (plan.nudges) parts.push(`${plural(plan.nudges, "nudge", "nudges")} will be replaced.`);
  if (plan.manualKept) parts.push(`${plural(plan.manualKept, "offset set by hand is", "offsets set by hand are")} kept.`);
  return parts.join(" ");
}

export function continueGateText(items: { camera: string; file: string }[]): string {
  const names = items.map((x) => `${x.camera} ${x.file}`).join(", ");
  const head = items.length === 1 ? "1 recording still needs review" : `${items.length} recordings still need review`;
  return `${head}: ${names}. Continue anyway?`;
}

/** "GX010044" from a path, extension dropped. */
export const fileStem = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]+$/, "");

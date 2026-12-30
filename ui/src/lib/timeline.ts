import { playsOriginal } from "./originalPlayer";
import type { Camera, Fps, Job, JobStatus, Project, Recording, SyncResult } from "../api/types";
import { jobStatusKey, latestJob } from "./jobs";
import type { DisplayStatus } from "./status";
import { toMaster } from "./syncMap";
import { formatTimecode } from "./timecode";
import { recGone } from "./missing";
import { openWarn, reasonText } from "./reasons";
import { recordingLabel, stemText } from "./recordingLabel";
import { rowStatus, startsText } from "./syncReview";

/** A span of master time, seconds. */
export interface View {
  start: number;
  end: number;
}

// ---- time <-> px ---------------------------------------------------------------------------------

export const timeToX = (t: number, v: View, widthPx: number): number => ((t - v.start) / (v.end - v.start)) * widthPx;
export const xToTime = (x: number, v: View, widthPx: number): number => v.start + (x / widthPx) * (v.end - v.start);

// ---- zoom and pan ---------------------------------------------------------------------------------

/** Pixels one frame takes at the deepest zoom. */
export const FRAME_PX = 8;

/** Narrowest view: one frame ≈ 8 px across `widthPx`. */
export const minSpan = (widthPx: number, fps: Fps): number => (Math.max(1, widthPx) / FRAME_PX) * (fps.den / fps.num);

/** Keep the span (up to the extent's) and slide the view inside the extent. */
export function clampView(v: View, extent: View): View {
  const span = Math.min(v.end - v.start, extent.end - extent.start);
  let start = Math.max(extent.start, Math.min(v.start, extent.end - span));
  if (!Number.isFinite(start)) start = extent.start;
  return { start, end: start + span };
}

/** Zoom by `factor` (>1 in) keeping `anchorT` at the same screen position. */
export function zoomAt(v: View, factor: number, anchorT: number, extent: View, min: number): View {
  const span = v.end - v.start;
  const max = extent.end - extent.start;
  const next = Math.min(max, Math.max(Math.min(min, max), span / factor));
  const frac = span > 0 ? (anchorT - v.start) / span : 0.5;
  return clampView({ start: anchorT - frac * next, end: anchorT - frac * next + next }, extent);
}

export const panBy = (v: View, dt: number, extent: View): View => clampView({ start: v.start + dt, end: v.end + dt }, extent);

const SLIDER_MAX = 1000;

/** Zoom slider position 0 (whole set) … 1000 (deepest), log scale. */
export function spanToSlider(span: number, min: number, max: number): number {
  if (max <= min) return 0;
  const f = Math.log(max / Math.min(max, Math.max(min, span))) / Math.log(max / min);
  return Math.round(f * SLIDER_MAX);
}

export const sliderToSpan = (pos: number, min: number, max: number): number =>
  max <= min ? max : max / Math.pow(max / min, pos / SLIDER_MAX);

// ---- ruler -----------------------------------------------------------------------------------------

/** The true minus sign, as everywhere else in the UI. */
export const MINUS = "\u2212";

export const TICK_STEPS = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800] as const;
/** The small ticks between two times: how many parts each step is cut into. */
const TICK_PARTS: Record<number, number> = { 1: 4, 2: 2, 5: 5, 10: 5, 30: 3, 60: 4, 120: 4, 300: 5, 600: 5, 1800: 6 };
const MIN_TICK_GAP_PX = 72;

/** The finest step whose labels keep at least 72 px apart; 30 min at most. */
export function tickStep(span: number, widthPx: number): number {
  const pxPerS = widthPx / span;
  return TICK_STEPS.find((s) => s * pxPerS >= MIN_TICK_GAP_PX) ?? TICK_STEPS[TICK_STEPS.length - 1];
}

export function tickTimes(v: View, step: number): number[] {
  const out: number[] = [];
  for (let t = Math.ceil(v.start / step) * step; t <= v.end; t += step) out.push(Object.is(t, -0) ? 0 : t);
  return out;
}

/** The small ticks between the times `step` apart. */
export function smallTicks(v: View, step: number): number[] {
  const parts = TICK_PARTS[step] ?? 1;
  const part = step / parts;
  const out: number[] = [];
  for (let k = Math.ceil(v.start / part); k * part <= v.end; k++) if (k % parts !== 0) out.push(k * part);
  return out;
}

/** `M:SS`, `H:MM:SS` from an hour, a leading minus before the master starts. */
export function tickLabel(t: number): string {
  const a = Math.round(Math.abs(t));
  const h = Math.floor(a / 3600);
  const m = Math.floor(a / 60) % 60;
  const s = String(a % 60).padStart(2, "0");
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return t < 0 && a > 0 ? `${MINUS}${body}` : body;
}

// ---- lanes -----------------------------------------------------------------------------------------

export interface CoverageBlock {
  recId: string;
  cameraId: string;
  /** First file's name without extension. */
  name: string;
  /** Parent folder when another recording of the camera has the same name, else null. */
  suffix: string | null;
  /** First open warn reason (short, plus the referenced recording), null when there is none. */
  reason: string | null;
  chapters: number;
  /** Master time, seconds. */
  start: number;
  end: number;
  status: DisplayStatus;
  offline: boolean;
  /** offline because its file was moved or deleted, not because its drive is away */
  gone?: boolean;
  hasProxy: boolean;
  /** no preview yet, but its own files can be played until there is one (lib/originalPlayer) */
  original: boolean;
  /** Latest proxy job for the recording, null when there is none. */
  proxyJob: JobStatus | null;
}

export interface LaneInfo {
  camera: Camera;
  blocks: CoverageBlock[];
  /** Recordings with no offset yet: they can't be placed. */
  unsynced: Recording[];
  /** Display status of each unsynced recording (Needs offset, Running, Not synced, Failed). */
  unsyncedStatus: Record<string, DisplayStatus>;
  /** Most urgent status in the lane; null when everything is synced and online. */
  badge: DisplayStatus | null;
  /** Why the lane's badge is there: "{recording}: {reason}" from the recording that produced it, null when it has no reason. */
  note: { text: string; more: number } | null;
}

const PLACED = new Set(["ok", "needs_review", "manual"]);
/** A recording with this status has its place on the music. */
export const isPlaced = (status: string | undefined) => !!status && PLACED.has(status);
/** Most urgent first. "Set by hand" is last but still shown: a hand-set offset must never look automatic. */
const URGENCY: DisplayStatus[] = ["manual_required", "needs_review", "failed", "running", "pending", "offline", "manual"];

/** Cameras with any footage: one whose only import failed has no recordings, so no lane, tile, mix share or room-sound choice. */
export const camerasWithFootage = <C extends { recordings: unknown[] }>(project: { cameras: C[] }): C[] => project.cameras.filter((c) => c.recordings.length > 0);

let laneMemo: { project: Project; key: string; lanes: LaneInfo[] } | null = null;

/**
 * The lanes of the timeline. They depend on the project and on each job's state, never on its
 * progress: called again with the same project and jobs that only moved along, it hands back the
 * same array, so a progress tick doesn't redraw the lanes (audit U2).
 */
export function laneData(project: Project, jobs: Job[]): LaneInfo[] {
  const key = jobStatusKey(jobs);
  if (laneMemo && laneMemo.project === project && laneMemo.key === key) return laneMemo.lanes;
  const lanes = buildLanes(project, jobs);
  laneMemo = { project, key, lanes };
  return lanes;
}

function buildLanes(project: Project, jobs: Job[]): LaneInfo[] {
  return camerasWithFootage(project).map((camera) => {
    const blocks: CoverageBlock[] = [];
    const unsynced: Recording[] = [];
    const unsyncedStatus: Record<string, DisplayStatus> = {};
    const seen = new Set<DisplayStatus>();
    for (const r of camera.recordings) {
      const sync = project.sync[r.id];
      const status = rowStatus(sync, latestJob(jobs, "sync", r.id));
      seen.add(status);
      if (r.offline) seen.add("offline");
      if (!sync || !PLACED.has(sync.status)) {
        unsynced.push(r);
        unsyncedStatus[r.id] = status;
        continue;
      }
      const label = recordingLabel(r, camera, project);
      blocks.push({
        recId: r.id,
        cameraId: camera.id,
        name: label.name.replace(/ \+\d+$/, ""),
        suffix: label.suffix,
        reason: openWarn(sync) ? reasonText(openWarn(sync)!, project) : null,
        chapters: r.files.length,
        start: toMaster(sync, 0),
        end: toMaster(sync, r.duration_s),
        status,
        offline: r.offline,
        ...(recGone(r) && { gone: true }),
        hasProxy: r.proxy_path !== null,
        original: r.proxy_path === null && playsOriginal(r),
        proxyJob: latestJob(jobs, "proxy", r.id)?.status ?? null,
      });
    }
    blocks.sort((a, b) => a.start - b.start);
    const flagged = camera.recordings
      .map((r) => ({ r, w: openWarn(project.sync[r.id]), u: URGENCY.indexOf(rowStatus(project.sync[r.id], latestJob(jobs, "sync", r.id))) }))
      .filter((x) => x.w)
      .sort((a, b) => a.u - b.u);
    const top = flagged[0];
    const note = top ? { text: `${stemText(recordingLabel(top.r, camera, project))}: ${reasonText(top.w!, project)}`, more: flagged.length - 1 } : null;
    return { camera, blocks, unsynced, unsyncedStatus, note, badge: URGENCY.find((s) => seen.has(s)) ?? null };
  });
}

const EMPTY_SPAN_S = 60;

/** Master [0, duration] plus every block (cameras often start before the master). */
export function timelineExtent(masterDuration: number, lanes: LaneInfo[]): View {
  let start = 0;
  let end = Math.max(0, masterDuration);
  for (const l of lanes)
    for (const b of l.blocks) {
      start = Math.min(start, b.start);
      end = Math.max(end, b.end);
    }
  if (end - start <= 0) end = start + EMPTY_SPAN_S;
  return { start, end };
}

export function blockGeometry(b: { start: number; end: number }, v: View, widthPx: number) {
  const left = timeToX(b.start, v, widthPx);
  const width = timeToX(b.end, v, widthPx) - left;
  return { left, width };
}

export const activeBlock = (blocks: CoverageBlock[], t: number): CoverageBlock | null =>
  blocks.find((b) => t >= b.start && t <= b.end) ?? null;

/** Every real block edge (pre-roll and tail included) plus the master's start and end: ↑ / ↓ jump between them. */
export function coverageEdges(lanes: LaneInfo[], masterDuration: number): number[] {
  const set = new Set<number>([0, masterDuration]);
  for (const l of lanes) for (const b of l.blocks) for (const e of [b.start, b.end]) set.add(e);
  return [...set].sort((a, b) => a - b);
}

const EDGE_EPS = 1e-3;

export function nextEdge(edges: number[], t: number, dir: 1 | -1): number | null {
  if (dir > 0) return edges.find((e) => e > t + EDGE_EPS) ?? null;
  for (let i = edges.length - 1; i >= 0; i--) if (edges[i] < t - EDGE_EPS) return edges[i];
  return null;
}

// ---- video grid ------------------------------------------------------------------------------------

export interface GridLayout {
  cols: number;
  rows: number;
  /** Grid column line per tile, in half-tile units (each tile spans 2), so a short last row can be centred. */
  cells: { col: number }[];
}

/** 1–3 cameras in one row, 4 as 2×2, 5 as 3 + 2 (bottom row centred); more fill rows of 3. */
export function gridLayout(n: number): GridLayout {
  const cols = n <= 3 ? Math.max(1, n) : n === 4 ? 2 : 3;
  const rows = Math.max(1, Math.ceil(n / cols));
  const cells: { col: number }[] = [];
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - row * cols : cols;
    cells.push({ col: (cols - inRow) + (i % cols) * 2 + 1 });
  }
  return { cols, rows, cells };
}

/** Width/height (%) of the output-aspect crop of a narrower picture shown `contain` in a 16:9 tile. */
export function cropGuide(videoAspect: number, outputAspect: number, tileAspect = 16 / 9): { w: number; h: number } | null {
  if (!(videoAspect > 0) || videoAspect >= outputAspect - 0.01) return null;
  // the picture's width in the tile (fraction), then the output-aspect crop across that full width
  const vw = Math.min(1, videoAspect / tileAspect);
  const vh = Math.min(1, tileAspect / videoAspect);
  const h = Math.min(vh, (vw * tileAspect) / outputAspect);
  return { w: vw * 100, h: h * 100 };
}

export function parseAspect(label: string): number | null {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(label.trim());
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
}

// ---- auto-follow -------------------------------------------------------------------------------------

/** While playing: once the playhead leaves the view, page so it sits at the left edge. Null when in view. */
export function followView(v: View, t: number, extent: View): View | null {
  if (t >= v.start && t <= v.end) return null;
  return clampView({ start: t, end: t + (v.end - v.start) }, extent);
}

// ---- throttle ----------------------------------------------------------------------------------------

/** Leading call at once, then at most one per `ms` carrying the latest arguments. */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: A | null = null;
  const fire = () => {
    timer = null;
    if (!pending) return;
    const args = pending;
    pending = null;
    last = Date.now();
    fn(...args);
  };
  return {
    call(...args: A) {
      pending = args;
      const wait = last + ms - Date.now();
      if (wait <= 0 && !timer) fire();
      else if (!timer) timer = setTimeout(fire, Math.max(0, wait));
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

// ---- frame ticks -------------------------------------------------------------------------------------

/** Frame gridlines appear below this much visible time. */
export const FRAME_TICKS_BELOW_S = 10;
const FRAME_LABEL_STEPS = [1, 2, 5, 10, 15];
/** Draw a line per frame only when frames are at least this far apart. */
const FRAME_LINE_MIN_PX = 3;

/**
 * Below 10 s of view: a gridline per frame (a one-frame error reads as one cell) and drop-frame
 * `;FF` labels at least 72 px apart (none when only whole seconds have that room). Null above 10 s.
 */
export function frameTicks(v: View, widthPx: number, fps: Fps): { lines: number[]; labels: { t: number; text: string }[] } | null {
  const span = v.end - v.start;
  if (span > FRAME_TICKS_BELOW_S || widthPx <= 0) return null;
  const frame = fps.den / fps.num;
  const pxPerFrame = (widthPx / span) * frame;
  const first = Math.ceil(v.start / frame - 1e-9);
  const last = Math.floor(v.end / frame + 1e-9);
  const lines: number[] = [];
  if (pxPerFrame >= FRAME_LINE_MIN_PX) for (let k = first; k <= last; k++) lines.push(k * frame);
  const step = FRAME_LABEL_STEPS.find((n) => n * pxPerFrame >= MIN_TICK_GAP_PX); // no room for more than one a second: the frame would read the same on each, so the ruler keeps its M:SS
  const labels: { t: number; text: string }[] = [];
  if (step) for (let k = Math.ceil(first / step) * step; k <= last; k += step) {
    const t = k * frame + 0; // + 0 turns -0 into 0
    labels.push({ t, text: signedTimecode(t + frame / 2, fps).slice(-3) });
  }
  return { lines, labels };
}

// ---- readouts ----------------------------------------------------------------------------------------

/** Timecode with a true minus before the master starts (camera pre-roll). */
export function signedTimecode(t: number, fps: Fps): string {
  const half = fps.den / fps.num / 2;
  return t < -half ? `${MINUS}${formatTimecode(-t + half, fps)}` : formatTimecode(Math.max(0, t), fps); // to the nearest frame before 0: never "−0"
}

/** "Starts 1:05 before the music · 95% sure": a camera's position, on its tile. */
export const syncReadout = (sync: SyncResult): string =>
  `Starts ${startsText(sync.offset_s + sync.nudge_s).replace(/^With/, "with")} · ${Math.round(sync.confidence * 100)}% sure`;

/** Soft gate: each status counted on its own ("1 needs a look · 1 needs lining up"); "" when none. */
export function gateText(c: { needs_review: number; manual_required: number; failed: number }): string {
  const parts: string[] = [];
  if (c.needs_review) parts.push(`${c.needs_review} ${c.needs_review === 1 ? "needs" : "need"} a look`);
  if (c.manual_required) parts.push(`${c.manual_required} ${c.manual_required === 1 ? "needs" : "need"} lining up`);
  if (c.failed) parts.push(`${c.failed} ${c.failed === 1 ? "sync" : "syncs"} failed`);
  return parts.join(" · ");
}

// ---- wheel ---------------------------------------------------------------------------------------------

/** Pixels per line for WheelEvent.DOM_DELTA_LINE (Firefox, some mice). */
const WHEEL_LINE_PX = 16;

/** WheelEvent delta in px whatever its deltaMode (0 px, 1 lines, 2 pages). */
export function wheelPixels(delta: number, deltaMode: number, pagePx: number): number {
  return deltaMode === 1 ? delta * WHEEL_LINE_PX : deltaMode === 2 ? delta * pagePx : delta;
}

/** sessionStorage key: the Timeline's camera count, so the next load's skeleton has the right shape. */
export const cameraCountKey = (projectId: string) => `boothsync.timeline.cameras.${projectId}`;

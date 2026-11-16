import type { Camera, Fps, Job, Project, Recording } from "../api/types";
import { latestJob } from "./jobs";
import type { DisplayStatus } from "./status";
import { toMaster } from "./syncMap";
import { rowStatus, fileStem } from "./syncReview";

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

export const TICK_STEPS = [1, 5, 10, 60, 300] as const;
const MIN_TICK_GAP_PX = 72;

/** The finest step whose labels keep at least 72 px apart; 5 min at most. */
export function tickStep(span: number, widthPx: number): number {
  const pxPerS = widthPx / span;
  return TICK_STEPS.find((s) => s * pxPerS >= MIN_TICK_GAP_PX) ?? TICK_STEPS[TICK_STEPS.length - 1];
}

export function tickTimes(v: View, step: number): number[] {
  const out: number[] = [];
  for (let t = Math.ceil(v.start / step) * step; t <= v.end; t += step) out.push(Object.is(t, -0) ? 0 : t);
  return out;
}

/** `M:SS`, `H:MM:SS` from an hour, a leading minus before the master starts. */
export function tickLabel(t: number): string {
  const a = Math.round(Math.abs(t));
  const h = Math.floor(a / 3600);
  const m = Math.floor(a / 60) % 60;
  const s = String(a % 60).padStart(2, "0");
  const body = h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
  return t < 0 && a > 0 ? `-${body}` : body;
}

// ---- lanes -----------------------------------------------------------------------------------------

export interface CoverageBlock {
  recId: string;
  cameraId: string;
  /** First file's name without extension. */
  name: string;
  chapters: number;
  /** Master time, seconds. */
  start: number;
  end: number;
  status: DisplayStatus;
  offline: boolean;
  hasProxy: boolean;
}

export interface LaneInfo {
  camera: Camera;
  blocks: CoverageBlock[];
  /** Recordings with no offset yet: they can't be placed. */
  unsynced: Recording[];
  /** Most urgent status in the lane; null when everything is synced and online. */
  badge: DisplayStatus | null;
}

const PLACED = new Set(["ok", "needs_review", "manual"]);
const URGENCY: DisplayStatus[] = ["manual_required", "needs_review", "failed", "running", "pending", "offline"];

export function laneData(project: Project, jobs: Job[]): LaneInfo[] {
  return project.cameras.map((camera) => {
    const blocks: CoverageBlock[] = [];
    const unsynced: Recording[] = [];
    const seen = new Set<DisplayStatus>();
    for (const r of camera.recordings) {
      const sync = project.sync[r.id];
      const status = rowStatus(sync, latestJob(jobs, "sync", r.id));
      seen.add(status);
      if (r.offline) seen.add("offline");
      if (!sync || !PLACED.has(sync.status)) {
        unsynced.push(r);
        continue;
      }
      blocks.push({
        recId: r.id,
        cameraId: camera.id,
        name: fileStem(r.files[0] ?? r.id),
        chapters: r.files.length,
        start: toMaster(sync, 0),
        end: toMaster(sync, r.duration_s),
        status,
        offline: r.offline,
        hasProxy: r.proxy_path !== null,
      });
    }
    blocks.sort((a, b) => a.start - b.start);
    return { camera, blocks, unsynced, badge: URGENCY.find((s) => seen.has(s)) ?? null };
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

/** A file name fits in a block from this width. */
export const NAME_MIN_PX = 80;

export function blockGeometry(b: { start: number; end: number }, v: View, widthPx: number) {
  const left = timeToX(b.start, v, widthPx);
  const width = timeToX(b.end, v, widthPx) - left;
  return { left, width, showName: width > NAME_MIN_PX };
}

export const activeBlock = (blocks: CoverageBlock[], t: number): CoverageBlock | null =>
  blocks.find((b) => t >= b.start && t <= b.end) ?? null;

/** Every block edge inside the master, plus its start and end: ↑ / ↓ jump between them. */
export function coverageEdges(lanes: LaneInfo[], masterDuration: number): number[] {
  const set = new Set<number>([0, masterDuration]);
  for (const l of lanes)
    for (const b of l.blocks) for (const e of [b.start, b.end]) set.add(Math.min(masterDuration, Math.max(0, e)));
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

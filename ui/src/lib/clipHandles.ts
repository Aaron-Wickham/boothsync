/**
 * One clip open (spec §5.2): its Start and End handles move on the beat grid, within 15–60 s, and say
 * the length. Pure; the engine snaps again (`set_span`), so what is drawn is what it keeps.
 */
import type { Grid } from "../api/types";
import { plural } from "./editPanel";
import { mmss } from "./clipsStep";
import type { View } from "./timeline";

export type ClipEdge = "start" | "end";
export interface ClipSpanTimes {
  start: number;
  end: number;
}
export interface SpanLimits {
  min: number;
  max: number;
}
export type Stopped = null | "min" | "max";

export const CLIP_LIMITS: SpanLimits = { min: 15, max: 60 };
export const BEATS_PER_BAR = 4;
/** the context either side of an open clip: two bars */
export const CONTEXT_BEATS = 2 * BEATS_PER_BAR;
const EPS = 1e-6;

/** The index of the beat nearest `t` (the earlier one on a tie, like the engine's `_nearest_beat`); -1 with no beats. */
export function nearestBeat(t: number, beats: number[]): number {
  if (!beats.length) return -1;
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  const k = Math.min(lo, beats.length - 1);
  return k > 0 && Math.abs(beats[k - 1] - t) <= Math.abs(beats[k] - t) ? k - 1 : k;
}

/** `t` on the nearest beat; `t` itself with no beats. */
export function snapToBeat(t: number, beats: number[]): number {
  const k = nearestBeat(t, beats);
  return k < 0 ? t : beats[k];
}

/** Within the limits, or (a clip already outside them) moving toward them without passing them, as the engine allows. */
function allowed(len: number, was: number, lim: SpanLimits): boolean {
  if (len >= lim.min - EPS && len <= lim.max + EPS) return true;
  return (was > lim.max && len >= lim.min - EPS && len < was - EPS) || (was < lim.min && len > was + EPS && len <= lim.max + EPS);
}

/**
 * The span with `edge` put on beat `k` (an index into `beats`), stopped at the 15 or 60 s limit: walking
 * back toward where the edge was until the length is allowed. `stopped` says which limit held it.
 */
function place(edge: ClipEdge, span: ClipSpanTimes, beats: number[], k: number, lim: SpanLimits): { start: number; end: number; stopped: Stopped } {
  const was = span.end - span.start;
  const from = nearestBeat(edge === "start" ? span.start : span.end, beats);
  let j = Math.max(0, Math.min(beats.length - 1, k));
  const at = (i: number) => (edge === "start" ? { start: beats[i], end: span.end } : { start: span.start, end: beats[i] });
  const len = (i: number) => {
    const s = at(i);
    return s.end - s.start;
  };
  let stopped: Stopped = null;
  if (!allowed(len(j), was, lim)) {
    stopped = len(j) > lim.max ? "max" : "min";
    const back = j < from ? 1 : -1;
    while (j !== from && !allowed(len(j), was, lim)) j += back;
    if (!allowed(len(j), was, lim)) return { ...span, stopped };
  }
  return { ...at(j), stopped };
}

/**
 * A handle moved `dBeats` beats along the grid (negative: earlier; ⇧ passes ±4, one bar), within the
 * limits. The edge first lands on its nearest beat.
 */
export function moveHandle(edge: ClipEdge, span: ClipSpanTimes, beats: number[], dBeats: number, limits: SpanLimits = CLIP_LIMITS): { start: number; end: number; stopped: Stopped } {
  if (!beats.length) return { ...span, stopped: null };
  const k = nearestBeat(edge === "start" ? span.start : span.end, beats);
  return place(edge, span, beats, k + dBeats, limits);
}

/** A handle dragged to time `t`: on the nearest of `beats` (pass the downbeats for whole bars), within the limits. */
export function dragHandle(edge: ClipEdge, span: ClipSpanTimes, beats: number[], t: number, limits: SpanLimits = CLIP_LIMITS): { start: number; end: number; stopped: Stopped } {
  if (!beats.length) return { ...span, stopped: null };
  return place(edge, span, beats, nearestBeat(t, beats), limits);
}

/** Bars between two times on the grid (beats between them / 4, to 2 places, as the engine counts them); null with no grid. */
export function barsBetween(beats: number[], start: number, end: number): number | null {
  if (beats.length < 2) return null;
  const pos = (t: number) => {
    const k = nearestBeat(t, beats);
    const j = beats[k] <= t ? k : k - 1;
    if (j < 0) return 0;
    if (j >= beats.length - 1) return beats.length - 1;
    return j + (t - beats[j]) / (beats[j + 1] - beats[j]);
  };
  return Math.round(((pos(end) - pos(start)) / BEATS_PER_BAR) * 100) / 100;
}

/** "0:42 · 24 bars"; the time alone when the bars are unknown. */
export const lengthLabel = (seconds: number, bars: number | null) => (bars === null ? mmss(seconds) : `${mmss(seconds)} · ${plural(bars, "bar")}`);

/** The panel's note when a handle stopped at a limit. */
export const stopNote = (s: Stopped) => (s === "max" ? "A Reel is 60 s at most" : s === "min" ? "A Reel is at least 15 s" : null);

/** "Drop at 0:03": where a drop lands in the clip. */
export const dropAtLabel = (dropT: number, clipStart: number) => `Drop at ${mmss(dropT - clipStart)}`;

/** "0:42 · 24 bars · drop at 0:03" (no drop in the clip: the length alone). */
export function clipOpenLine(span: ClipSpanTimes, bars: number | null, dropT: number | null): string {
  const len = lengthLabel(span.end - span.start, bars);
  return dropT === null ? len : `${len} · drop at ${mmss(dropT - span.start)}`;
}

/** "3:22.1": a handle's time on the master, to a tenth. */
export function tenths(t: number): string {
  const d = Math.max(0, Math.round(t * 10));
  const s = Math.floor(d / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${d % 10}`;
}

/** The view an open clip zooms to: two bars either side (eight beats of the grid, else 8 × the median beat). */
export function clipView(span: ClipSpanTimes, beats: number[], beatS = 0.5): View {
  const before = nearestBeat(span.start, beats);
  const after = nearestBeat(span.end, beats);
  const start = before - CONTEXT_BEATS >= 0 ? beats[before - CONTEXT_BEATS] : span.start - CONTEXT_BEATS * beatS;
  const end = after >= 0 && after + CONTEXT_BEATS < beats.length ? beats[after + CONTEXT_BEATS] : span.end + CONTEXT_BEATS * beatS;
  return { start, end };
}

/** The grid's beat times and its downbeats (⇧: whole bars). */
export function gridTimes(grid: Grid | null): { beats: number[]; downbeats: number[] } {
  const all = grid?.beats ?? [];
  return { beats: all.map((b) => b.t), downbeats: all.filter((b) => b.beat_in_bar === 1 && b.bar > 0).map((b) => b.t) };
}

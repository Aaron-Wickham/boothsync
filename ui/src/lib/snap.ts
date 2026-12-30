/** Snap: a scrub lands on a drop, a song's start, a beat or a bar, whichever the zoom can tell apart. */
import type { AnalysisData, Grid, GridBeat } from "../api/types";
import { BEAT_MIN_PX, beatPeriod, BEATS_PER_BAR, beatsInView, dropNumber } from "./songMap";
import { timeToX, type View } from "./timeline";

/** Remembered on this Mac, for every project; on until turned off. */
export const SNAP_KEY = "boothsync:snap";
export const NO_BEATS = "No beats found yet";

/** a drop or a song's start pulls from this far (px), before any beat does */
const PULL_PX = 7;
/** past the first and last beat by more than this (s), nothing pulls */
const OUTSIDE_S = 1;
const EPS = 1e-6;

export interface SnapHit {
  t: number;
  /** what it landed on: "Drop 5", "Song 3 starts", "Bar 12, beat 3" */
  label: string;
}

const isBar = (b: GridBeat) => b.beat_in_bar === 1 && b.bar >= 1;
const unsureAt = (g: Grid, t: number) => g.unsure.some(([a, b]) => t > a + EPS && t < b - EPS);

/** What the zoom has room for: beats, only bars, or neither. */
function detail(g: Grid, view: View, widthPx: number): "beats" | "bars" | null {
  if (widthPx <= 0 || g.beats.length < 2) return null;
  const beatPx = (beatPeriod(g) * widthPx) / Math.max(EPS, view.end - view.start);
  return beatPx >= BEAT_MIN_PX - EPS ? "beats" : beatPx * BEATS_PER_BAR >= BEAT_MIN_PX - EPS ? "bars" : null;
}

function nearest<T>(items: T[], at: (x: T) => number, t: number): T | null {
  let best: T | null = null;
  for (const x of items) if (best === null || Math.abs(at(x) - t) < Math.abs(at(best) - t)) best = x;
  return best;
}

/** The index of the last beat at or before `t` (-1: before them all). */
function beatBefore(beats: GridBeat[], t: number): number {
  let lo = 0;
  let hi = beats.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid].t <= t + EPS) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The nearest beat, or the nearest bar's first beat. */
function nearestLine(beats: GridBeat[], t: number, bars: boolean): GridBeat | null {
  const ok = (b: GridBeat) => !bars || isBar(b);
  let i = beatBefore(beats, t);
  let j = i + 1;
  while (i >= 0 && !ok(beats[i])) i--;
  while (j < beats.length && !ok(beats[j])) j++;
  const a = beats[i];
  const b = beats[j];
  if (!a || !b) return a ?? b ?? null;
  return t - a.t <= b.t - t ? a : b;
}

/** Where a scrub at `t` lands; null: nothing to land on there, it stays where the pointer is. */
export function snapAt(data: Pick<AnalysisData, "drops" | "songs" | "grid">, view: View, widthPx: number, t: number): SnapHit | null {
  const { grid } = data;
  const beats = grid.beats;
  if (widthPx <= 0 || beats.length < 2) return null;
  const pull = (PULL_PX * (view.end - view.start)) / widthPx;
  const drop = nearest(data.drops.filter((d) => d.visible), (d) => d.t, t);
  if (drop && Math.abs(drop.t - t) <= pull) return { t: drop.t, label: `Drop ${dropNumber(data as AnalysisData, drop)}` };
  const song = nearest(data.songs, (s) => s.start, t);
  if (song && Math.abs(song.start - t) <= pull) return { t: song.start, label: `Song ${data.songs.indexOf(song) + 1} starts` };
  if (t < beats[0].t - OUTSIDE_S || t > beats[beats.length - 1].t + OUTSIDE_S || unsureAt(grid, t)) return null;
  const fine = detail(grid, view, widthPx) === "beats";
  const b = nearestLine(beats, t, !fine);
  if (!b) return null;
  return { t: b.t, label: b.bar < 1 ? "Before bar 1" : fine ? `Bar ${b.bar}, beat ${b.beat_in_bar}` : `Bar ${b.bar}` };
}

/** The lines a scrub lands on, drawn while Snap is on (x, px): beats and bars, only bars, or none, by the zoom. */
export function snapLines(grid: Grid, view: View, widthPx: number): { beats: number[]; bars: number[] } {
  const d = detail(grid, view, widthPx);
  const out = { beats: [] as number[], bars: [] as number[] };
  if (!d) return out;
  for (const b of beatsInView(grid, view)) {
    if (unsureAt(grid, b.t)) continue;
    if (isBar(b)) out.bars.push(timeToX(b.t, view, widthPx));
    else if (d === "beats") out.beats.push(timeToX(b.t, view, widthPx));
  }
  return out;
}

/**
 * The export's fades, the same maths as the engine (engine/src/boothsync/export/fades.py), so the
 * handles, the drawn ramps and the intro/outro preview show what Premiere will get.
 *
 * Times are master seconds (negative before the master file starts). S and E are the start and end
 * handles, M0 and M1 the music's start and end.
 */
import type { ExportLimits, ExportView } from "../api/types";
import type { View } from "./timeline";

export type Curve = "equal_power" | "equal_gain";
/** keep in step with the engine's CROSSFADE_CURVE */
export const CROSSFADE_CURVE: Curve = "equal_power";

export interface FadePlan {
  /** S */
  start: number;
  /** E */
  end: number;
  /** M0 */
  musicStart: number;
  /** M1 */
  musicEnd: number;
  /** picture fade, s */
  picture: number;
  /** room fade, s */
  room: number;
  /** crossfade, s */
  cross: number;
}

export type Edge = "start" | "end";
export type FadePreview = "intro" | "outro";

/** 0 -> 1 as u goes 0 -> 1 (clamped). Falling is riseCurve(1 - u). */
export function riseCurve(u: number, curve: Curve): number {
  const c = Math.min(1, Math.max(0, u));
  const s = Math.sin((Math.PI / 2) * c);
  return curve === "equal_power" ? s : s * s;
}

/** 0 at a, 1 at b (a > b ramps down) */
const ramp = (t: number, a: number, b: number) => riseCurve((t - a) / (b - a), CROSSFADE_CURVE);

/** V1 opacity: up over [S, S+p], down over [E-p, E]. */
export function pictureOpacity(t: number, p: FadePlan): number {
  return Math.min(ramp(t, p.start, p.start + p.picture), ramp(t, p.end, p.end - p.picture));
}

/** A2: up over [S, S+r], full until M0, down over [M0, M0+x]; up over [M1-x, M1], full until E-r, down to E. */
export function roomGain(t: number, p: FadePlan): number {
  if (t < p.musicEnd - p.cross) return Math.min(ramp(t, p.start, p.start + p.room), ramp(t, p.musicStart + p.cross, p.musicStart));
  return Math.min(ramp(t, p.musicEnd - p.cross, p.musicEnd), ramp(t, p.end, p.end - p.room));
}

/** A1: up over [M0, M0+x], down over [M1-x, M1]. */
export function masterGain(t: number, p: FadePlan): number {
  return Math.min(ramp(t, p.musicStart, p.musicStart + p.cross), ramp(t, p.musicEnd, p.musicEnd - p.cross));
}

/** The plan the engine would use for this view; null while the export is blocked. */
export function fadePlan(v: ExportView | null): FadePlan | null {
  if (!v?.effective || !v.music) return null;
  const s = v.settings;
  return {
    start: v.effective.start,
    end: v.effective.end,
    musicStart: v.music[0],
    musicEnd: v.music[1],
    picture: s.picture_fade_s,
    room: s.room_fade_s,
    cross: s.crossfade_s,
  };
}

export type Span = [number, number];

/**
 * Where the picture and the master rise and fall, for drawing. The room sound's ramps sit on these
 * (its rise and fall at the handles alongside the picture's, its crossfade with the master's), so
 * they aren't drawn twice.
 */
export function fadeRamps(p: FadePlan): { picture: Span[]; master: Span[] } {
  return {
    picture: [
      [p.start, p.start + p.picture],
      [p.end - p.picture, p.end],
    ],
    master: [
      [p.musicStart, p.musicStart + p.cross],
      [p.musicEnd - p.cross, p.musicEnd],
    ],
  };
}

/** Show the start: [S - 10, M0 + 20]. Show the end: [M1 - 20, E + 10]. */
export function previewView(which: FadePreview, p: FadePlan): View {
  return which === "intro" ? { start: p.start - 10, end: p.musicStart + 20 } : { start: p.musicEnd - 20, end: p.end + 10 };
}

const side = (edge: Edge) => (edge === "start" ? "before" : "after");
const name = (edge: Edge) => (edge === "start" ? "Start" : "End");

/** "Start: 15 s before the music. Use arrow keys to move." */
export const handleLabel = (edge: Edge, s: number) => `${name(edge)}: ${s} s ${side(edge)} the music. Use arrow keys to move.`;
/** "Start · 15 s before" */
export const handleChip = (edge: Edge, s: number) => `${name(edge)} · ${s} s ${side(edge)}`;

const bounds = (edge: Edge, lim: ExportLimits): [number, number] => (edge === "start" ? [lim.lead_min, lim.lead_max] : [lim.tail_min, lim.tail_max]);
const clampTo = (edge: Edge, s: number, lim: ExportLimits) => {
  const [lo, hi] = bounds(edge, lim);
  return Math.min(hi, Math.max(lo, s));
};

/** A handle dragged to master time t: whole seconds from the music, within the limits. */
export function secondsFromTime(edge: Edge, t: number, p: FadePlan, lim: ExportLimits): number {
  return clampTo(edge, Math.round(edge === "start" ? p.musicStart - t : t - p.musicEnd), lim);
}

/**
 * A handle moved `dx` seconds along the timeline (negative: left) from `s` seconds from the music.
 * Left is more time before the music for Start, and less after it for End.
 */
export function moveBy(edge: Edge, s: number, dx: number, lim: ExportLimits): number {
  return clampTo(edge, edge === "start" ? s - dx : s + dx, lim);
}

/** "Add a clip": the song looked at up close, and the part dragged over it. Pure; the engine puts the ends on the beat. */
import type { AnalysisData, EffectiveDrop } from "../api/types";
import { CLIP_LIMITS, type ClipSpanTimes } from "./clipHandles";
import type { View } from "./timeline";

/** what shows either side of the song (s): a clip often starts in the mix */
export const PICK_MARGIN_S = 8;
/** the part "Pick a part" starts with (s) */
export const PICK_START_S = 30;

export function songView(data: AnalysisData, index: number): View {
  const s = data.songs[index];
  if (!s) return { start: 0, end: data.duration_s };
  return { start: Math.max(0, s.start - PICK_MARGIN_S), end: Math.min(data.duration_s, s.end + PICK_MARGIN_S) };
}

/** The drops you can see in a view, in order. */
export const dropsIn = (data: AnalysisData, v: View): EffectiveDrop[] => data.drops.filter((d) => d.visible && d.t >= v.start && d.t < v.end).sort((a, b) => a.t - b.t);

/** From where the pointer went down to where it is: inside the view, and never longer than a Reel. */
export function dragPick(from: number, to: number, v: View): ClipSpanTimes {
  const t = Math.min(v.end, Math.max(v.start, to));
  return t >= from ? { start: from, end: Math.min(t, from + CLIP_LIMITS.max) } : { start: Math.max(t, from - CLIP_LIMITS.max), end: from };
}

/** One end moved (a drag of it, or an arrow key), kept 15 to 60 s long and inside the view (which wins: a part at the edge of it can stay shorter). */
export function movePick(p: ClipSpanTimes, edge: "start" | "end", to: number, v: View): ClipSpanTimes {
  const { min, max } = CLIP_LIMITS;
  if (edge === "start") return { start: Math.max(v.start, Math.min(p.end - min, Math.max(p.end - max, to))), end: p.end };
  return { start: p.start, end: Math.min(v.end, Math.max(p.start + min, Math.min(p.start + max, to))) };
}

/** A first part to work from: 30 s in the middle of the view (all of a shorter one). */
export function firstPick(v: View): ClipSpanTimes {
  const len = Math.min(PICK_START_S, v.end - v.start);
  const start = v.start + (v.end - v.start - len) / 2;
  return { start, end: start + len };
}

export const pickTooShort = (p: ClipSpanTimes) => p.end - p.start < CLIP_LIMITS.min - 1e-6;

/**
 * Playback with a clip open (spec §5.4): it stays inside the clip, looping from its start, and the master
 * plays at the level the clip's export gives it (engine/src/setcut/export/clip.py `_master_item`): up from
 * silence over the first 2 frames, then down to silence over the clip's fade out on the equal-power curve.
 */
import { riseCurve } from "./exportFades";

/** the engine's FADE_IN_FRAMES */
export const FADE_IN_FRAMES = 2;
const DEFAULT_FRAME_S = 1 / 30;

export interface ClipTimes {
  start: number;
  end: number;
  fade_out_s: number;
}

/** The master's level (0..1) at master time t inside the clip; 0 outside it. */
export function clipMasterGain(t: number, clip: ClipTimes, frameS = DEFAULT_FRAME_S): number {
  if (t < clip.start || t > clip.end) return 0;
  const rise = Math.min(1, (t - clip.start) / (FADE_IN_FRAMES * frameS)); // Premiere keys it linearly
  const fade = clip.fade_out_s;
  const t0 = clip.end - fade;
  const fall = fade > 0 && t > t0 ? riseCurve(1 - (t - t0) / fade, "equal_power") : 1;
  return Math.min(rise, fall);
}

/** Where playback jumps once it passes the clip's end (its start); null while it is still inside. */
export function loopTime(t: number, clip: Pick<ClipTimes, "start" | "end">): number | null {
  return t >= clip.end ? clip.start : null;
}

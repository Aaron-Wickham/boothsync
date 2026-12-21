/**
 * Playback with a clip open (spec §5.4): it stays inside the clip, looping from its start, and the master
 * plays at the level the clip's export gives it (engine/src/boothsync/export/clip.py `_master_item`): up from
 * silence over the first 2 frames, then down to silence over the clip's fade out on the equal-power curve,
 * ending (silent) on the clip's last frame, one frame before its end.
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
  const t0 = clip.end - frameS - fade; // the export's fade ends on the last frame
  const fall = fade > 0 && t > t0 ? riseCurve(1 - (t - t0) / fade, "equal_power") : 1;
  return Math.min(rise, fall);
}

/** a seek this far before the clip's start (more than a media element's rounding) is outside it */
const BEFORE_SLACK_S = 0.05;

/** Where playback jumps when it leaves the clip: its start, once it passes the end or is before the start; null inside. */
export function loopTime(t: number, clip: Pick<ClipTimes, "start" | "end">): number | null {
  return t >= clip.end || t < clip.start - BEFORE_SLACK_S ? clip.start : null;
}

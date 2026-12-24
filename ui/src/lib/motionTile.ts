/**
 * What a Motion preset looks like, for its tile: the picture over 16 beats with a drop in the middle, four cuts of
 * four beats, two before the drop and two after. Drawn from the preset's numbers, so one of the user's own draws
 * itself. A sketch of the engine's placement (edit/effects.py), not a copy of it.
 */
import type { MotionNumbers } from "./motionNumbers";

export const BEATS = 16;
export const DROP_BEAT = 8;
const CUT = 4;

export interface MotionFrame {
  /** beats from the start */
  beat: number;
  /** 1: the whole picture */
  scale: number;
  /** sideways and down, as a share of the picture */
  x: number;
  y: number;
  /** 0..1: how white it is */
  flash: number;
}

const eased = (kind: MotionNumbers["ease"], u: number) =>
  kind === "ease_in" ? u * u : kind === "ease_out" ? 1 - (1 - u) ** 2 : kind === "ease_in_out" ? u * u * (3 - 2 * u) : kind === "snap" ? 1 - (1 - Math.min(u * 4, 1)) ** 3 : u;

/** Whether each cut zooms in (else out). */
const DIRECTIONS: Record<MotionNumbers["direction"], boolean[]> = {
  music: [true, true, false, true],
  in: [true, true, true, true],
  out: [false, false, false, false],
  alternate: [true, false, true, false],
};

/** `on` false: nothing moves. */
export function motionFrame(n: MotionNumbers, on: boolean, beat: number): MotionFrame {
  if (!on) return { beat, scale: 1, x: 0, y: 0, flash: 0 };
  const cut = Math.min(BEATS / CUT - 1, Math.floor(beat / CUT));
  const u = eased(n.ease, (beat - cut * CUT) / CUT);
  const past = beat - DROP_BEAT;
  let zoom = (past < 0 ? n.zoom.build : n.zoom.drop) * (DIRECTIONS[n.direction][cut] ? u : 1 - u);
  let x = 0;
  let y = 0;
  let flash = 0;
  if (past >= 0) {
    if (past < n.punch_beats) zoom += n.punch_pct * (1 - past / n.punch_beats) ** 2;
    const on = n.pulse_kinds.includes("drop") ? past % n.pulse_every : 1;
    if (on < 0.5) zoom += n.pulse_pct * (1 - on * 2);
    if (n.drop_in === "flash" && past < 1) flash = 1 - past;
    if (n.light === "flash" && past < n.light_beats) flash = Math.max(flash, (n.light_pct / 100) * (1 - past / n.light_beats));
    if (n.light === "strobe" && past < n.light_beats) flash = Math.max(flash, (n.light_pct / 100) * Math.max(0, 1 - (past % 1) * 2));
  }
  if (n.drop_in === "whip" && Math.abs(past) < 0.5) x += (past < 0 ? -1 : 1) * 0.35 * (1 - Math.abs(past) * 2);
  x += Math.sin((beat / BEATS) * Math.PI * 2) * n.pan_pct * 0.01;
  const w = beat * n.shake_speed * Math.PI;
  const sway = (n.shake / 100) * 0.06;
  x += sway * (0.6 * Math.sin(w + 0.4) + 0.4 * Math.sin(1.63 * w + 2.1));
  y += sway * (0.6 * Math.sin(0.87 * w + 1.9) + 0.4 * Math.sin(1.79 * w + 5.2));
  return { beat, scale: 1 + zoom / 100, x, y, flash };
}

/** `steps` + 1 frames over the 16 beats. */
export const motionFrames = (n: MotionNumbers, on: boolean, steps = BEATS * 8): MotionFrame[] =>
  Array.from({ length: steps + 1 }, (_, i) => motionFrame(n, on, (i / steps) * BEATS));

/** The zoom over time as an SVG path in a `w` × `h` box. Small zooms are drawn taller than they are, or they would be a flat line. */
export function motionPath(frames: MotionFrame[], w: number, h: number): string {
  const TOP = 0.36; // the biggest a built-in reaches
  return frames
    .map((f, i) => {
      const up = Math.min(1, Math.max(0, f.scale - 1) / TOP) ** 0.6;
      const at = Math.min(h, Math.max(0, h * (1 - up * 0.9) + f.y * h * 3));
      return `${i ? "L" : "M"}${((f.beat / BEATS) * w).toFixed(1)} ${at.toFixed(1)}`;
    })
    .join("");
}

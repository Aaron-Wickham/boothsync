import type { EffectKind, Shot } from "../api/types";

/**
 * Effect shapes, implemented once. The engine stores events (ShotEffect); this evaluates them from time
 * alone, so seeking, scrubbing and looping into the middle of an effect always draws the right frame.
 * Motion spans its whole shot: scale = scale_from + (scale_to - scale_from) * smoothstep(p), with p clamped
 * to 0..1. The clamp matters at a cut: when the clock is just past the shot's end but the tile on air is
 * still that shot, it holds its end scale instead of snapping to 1. Flash decays from its start over decay_s
 * and does not apply outside [start, end).
 */
export const SCALE_CAP = 1.35;

export interface EffectFrame {
  /** product of the active scales, centred zoom, capped at SCALE_CAP */
  scale: number;
  /** white overlay opacity, 0..1 */
  flash: number;
}

export const NO_EFFECT: EffectFrame = Object.freeze({ scale: 1, flash: 0 }) as EffectFrame;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (p: number) => p * p * (3 - 2 * p);

export function effectFrame(shot: Shot | null, t: number): EffectFrame {
  if (!shot || shot.effects.length === 0) return NO_EFFECT;
  let scale = 1;
  let flash = 0;
  for (const e of shot.effects) {
    if (e.kind === "motion") {
      const from = e.scale_from ?? 1;
      const to = e.scale_to ?? 1;
      const len = e.end - e.start;
      const p = len > 0 ? clamp01((t - e.start) / len) : 1;
      scale *= from + (to - from) * smoothstep(p);
    } else if (e.kind === "flash" && t >= e.start && t < e.end) {
      const d = e.decay_s ?? e.end - e.start;
      const p = d > 0 ? clamp01((t - e.start) / d) : 1;
      flash = Math.max(flash, 0.9 * e.amount * (1 - p));
    }
  }
  if (scale === 1 && flash === 0) return NO_EFFECT;
  return { scale: Math.min(scale, SCALE_CAP), flash };
}

/** The kinds of effect on this shot (for the inspector line), each once, Motion first. */
export function effectsAt(shot: Shot | null): EffectKind[] {
  if (!shot) return [];
  const have = new Set(shot.effects.map((e) => e.kind));
  return (["motion", "flash"] as const).filter((k) => have.has(k));
}

/** "in" when the shot's Motion zooms in (1 to 1 + z), "out" when it zooms out; null without Motion. */
export function motionDirection(shot: Shot | null): "in" | "out" | null {
  const m = shot?.effects.find((e) => e.kind === "motion");
  if (!m) return null;
  return (m.scale_to ?? 1) >= (m.scale_from ?? 1) ? "in" : "out";
}

/** "Motion (zoom in)", "Flash": the names the inspector line and the lane's accessible name use. */
export function effectLabels(shot: Shot | null): string[] {
  return effectsAt(shot).map((k) => (k === "motion" ? `Motion (zoom ${motionDirection(shot)})` : "Flash"));
}

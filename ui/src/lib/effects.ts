import type { EffectKind, Shot } from "../api/types";

/**
 * Effect shapes, implemented once (Phase 2c Global Constraints). The engine stores events
 * (ShotEffect, clipped to their shot); this evaluates them from time alone, so seeking, scrubbing and
 * looping into the middle of an effect always draws the right frame. `i` = event.amount (intensity / 100).
 * Decay progress is (t - start) / decay_s: decay_s is the event's unclipped length, so a punch-in cut
 * short by its shot still decays at the same rate; past `end` the event does not apply.
 */
export const SCALE_CAP = 1.35;

export interface EffectFrame {
  /** product of the active scales, centred zoom, capped at SCALE_CAP */
  scale: number;
  /** white overlay opacity, 0..1 */
  flash: number;
  /** loop the first `slice` seconds of the beat that starts at `start` (video only); null when no stutter is active */
  stutter: { start: number; slice: number } | null;
}

export const NO_EFFECT: EffectFrame = Object.freeze({ scale: 1, flash: 0, stutter: null }) as EffectFrame;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export function effectFrame(shot: Shot | null, t: number): EffectFrame {
  if (!shot || shot.effects.length === 0) return NO_EFFECT;
  let scale = 1;
  let flash = 0;
  let stutter: EffectFrame["stutter"] = null;
  for (const e of shot.effects) {
    if (!(t >= e.start && t < e.end)) continue;
    const i = e.amount;
    const d = e.decay_s ?? e.end - e.start;
    const p = d > 0 ? clamp01((t - e.start) / d) : 1;
    switch (e.kind) {
      case "punch_in":
        scale *= 1 + 0.25 * i * (1 - p) ** 3;
        break;
      case "pulse":
        scale *= 1 + 0.06 * i * (1 - p);
        break;
      case "push_in": {
        const [r0, r1] = e.ramp ?? [e.start, e.end];
        scale *= 1 + 0.15 * i * (r1 > r0 ? clamp01((t - r0) / (r1 - r0)) : 1);
        break;
      }
      case "flash":
        flash = Math.max(flash, 0.9 * i * (1 - p));
        break;
      case "stutter":
        if (e.slice_s != null && e.slice_s > 0) stutter = { start: e.start, slice: e.slice_s };
        break;
    }
  }
  if (scale === 1 && flash === 0 && !stutter) return NO_EFFECT;
  return { scale: Math.min(scale, SCALE_CAP), flash, stutter };
}

/** The kinds of effect on this shot (for the inspector line), each once, in a stable order. */
export function effectsAt(shot: Shot | null): EffectKind[] {
  if (!shot) return [];
  const order: EffectKind[] = ["push_in", "stutter", "punch_in", "flash", "pulse"];
  const have = new Set(shot.effects.map((e) => e.kind));
  return order.filter((k) => have.has(k));
}

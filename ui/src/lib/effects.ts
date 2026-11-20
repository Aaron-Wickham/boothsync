import type { EffectKind, Shot, ShotEffect } from "../api/types";

/**
 * Effect shapes, implemented once. The engine stores events (ShotEffect); this evaluates them from time
 * alone, so seeking, scrubbing and looping into the middle of an effect always draws the right frame.
 * Motion runs at an even speed, as the export's two Scale keys per event do in Premiere: scale = scale_from
 * + (scale_to - scale_from) * p, with p clamped to 0..1. A cut holding a drop past its start has two Motion
 * events (before the drop, from the drop): the one holding t applies (before the first: the first; past the
 * last: the last). The clamp matters at a cut: when the clock is just past the shot's end but the tile on
 * air is still that shot, it holds its end scale instead of snapping to 1.
 */
export const SCALE_CAP = 1.35;

export interface EffectFrame {
  /** centred zoom, capped at SCALE_CAP */
  scale: number;
}

export const NO_EFFECT: EffectFrame = Object.freeze({ scale: 1 }) as EffectFrame;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** The cut's Motion events in time order (one, or one per stretch split at a drop). */
export function motionEvents(shot: Pick<Shot, "effects"> | null): ShotEffect[] {
  return (shot?.effects ?? []).filter((e) => e.kind === "motion").sort((a, b) => a.start - b.start);
}

/** The scale of one Motion event at t: straight from scale_from at its start to scale_to at its end. */
export function motionScaleAt(e: ShotEffect, t: number): number {
  const from = e.scale_from ?? 1;
  const to = e.scale_to ?? 1;
  const len = e.end - e.start;
  const p = len > 0 ? clamp01((t - e.start) / len) : 1;
  return from + (to - from) * p;
}

export function effectFrame(shot: Shot | null, t: number): EffectFrame {
  const ev = motionEvents(shot);
  if (ev.length === 0) return NO_EFFECT;
  let e = ev[0];
  for (const x of ev) if (t >= x.start) e = x;
  const scale = motionScaleAt(e, t);
  if (scale === 1) return NO_EFFECT;
  return { scale: Math.min(scale, SCALE_CAP) };
}

/** The kinds of effect on this shot (for the inspector line), each once, Motion first. */
export function effectsAt(shot: Shot | null): EffectKind[] {
  if (!shot) return [];
  const have = new Set(shot.effects.map((e) => e.kind));
  return (["motion"] as const).filter((k) => have.has(k));
}

/** "in" when the shot's Motion zooms in (1 to 1 + z), "out" when it zooms out; null without Motion. */
export function motionDirection(shot: Shot | null): "in" | "out" | null {
  const m = motionEvents(shot)[0];
  if (!m) return null;
  return (m.scale_to ?? 1) >= (m.scale_from ?? 1) ? "in" : "out";
}

/** "Motion (zoom in)", "Motion (zoom in, out from the drop)": the name the inspector line and the lane's accessible name use. */
export function effectLabels(shot: Shot | null): string[] {
  const split = motionEvents(shot).length > 1 ? ", out from the drop" : "";
  return effectsAt(shot).map(() => `Motion (zoom ${motionDirection(shot)}${split})`);
}

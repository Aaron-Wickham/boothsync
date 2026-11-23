import type { EffectKind, MotionKey, MotionStyle, Shot, ShotEffect } from "../api/types";

/**
 * Effect shapes, implemented once. The engine stores events (ShotEffect); this evaluates them from time
 * alone, so seeking, scrubbing and looping into the middle of an effect always draws the right frame.
 * Motion runs at an even speed, as the export's two Scale keys per event do in Premiere: scale = scale_from
 * + (scale_to - scale_from) * p, with p clamped to 0..1. A cut holding a drop past its start has two Motion
 * events (before the drop, from the drop): the one holding t applies (before the first: the first; past the
 * last: the last). The clamp matters at a cut: when the clock is just past the shot's end but the tile on
 * air is still that shot, it holds its end scale instead of snapping to 1.
 *
 * Motion styles (the engine's `style` and `keys`): an event with `keys` follows straight lines through them,
 * scale and the window's centre (x, y as fractions of the picture) alike; a punch-in's crop is already the
 * floor of its events' scales (and a cut with no event still holds `Shot.punch`). A "flash" event has no
 * scale: it is a white fade from its peak (`amount`) at its start to nothing at its end.
 */
export const SCALE_CAP = 1.35;
/** A keyed event (a whip, a snap) is the engine's own path, kept inside the picture: it may go further. */
export const KEYED_CAP = 2;

export interface EffectFrame {
  /** the zoom, capped at SCALE_CAP (KEYED_CAP on a keyed event) */
  scale: number;
  /** where the window's centre sits, fractions of the picture; absent: the middle */
  x?: number;
  y?: number;
  /** a white flash over the picture, 0..1; absent: none */
  flash?: number;
}

export const NO_EFFECT: EffectFrame = Object.freeze({ scale: 1 }) as EffectFrame;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const isFlash = (e: ShotEffect) => e.style === "flash";

/** The cut's Motion events in time order (one, or one per stretch split at a drop); a flash is not one. */
export function motionEvents(shot: Pick<Shot, "effects"> | null): ShotEffect[] {
  return (shot?.effects ?? []).filter((e) => e.kind === "motion" && !isFlash(e)).sort((a, b) => a.start - b.start);
}

/** The cut's flash events (a white flash into a drop). */
export function flashEvents(shot: Pick<Shot, "effects"> | null): ShotEffect[] {
  return (shot?.effects ?? []).filter(isFlash);
}

/** Straight lines through `keys` at t (held before the first and after the last). */
export function keyAt(keys: MotionKey[], t: number): MotionKey {
  if (t <= keys[0].t) return keys[0];
  const last = keys[keys.length - 1];
  if (t >= last.t) return last;
  let i = 1;
  while (i < keys.length - 1 && keys[i].t < t) i++;
  const a = keys[i - 1];
  const b = keys[i];
  const p = b.t > a.t ? (t - a.t) / (b.t - a.t) : 1;
  return { t, scale: a.scale + (b.scale - a.scale) * p, x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p };
}

/** The scale of one Motion event at t: through its keys, else straight from scale_from at its start to scale_to at its end. */
export function motionScaleAt(e: ShotEffect, t: number): number {
  if (e.keys && e.keys.length) return keyAt(e.keys, t).scale;
  const from = e.scale_from ?? 1;
  const to = e.scale_to ?? 1;
  const len = e.end - e.start;
  const p = len > 0 ? clamp01((t - e.start) / len) : 1;
  return from + (to - from) * p;
}

/** The flash's strength at t: its peak at its start, fading straight to 0 at its end. */
export function flashAt(shot: Pick<Shot, "effects"> | null, t: number): number {
  let f = 0;
  for (const e of flashEvents(shot)) {
    if (t < e.start || t >= e.end) continue;
    const len = e.end - e.start;
    f = Math.max(f, clamp01(e.amount || 1) * (len > 0 ? 1 - (t - e.start) / len : 0));
  }
  return f;
}

export function effectFrame(shot: Shot | null, t: number): EffectFrame {
  const ev = motionEvents(shot);
  const flash = flashAt(shot, t);
  const punch = shot?.punch && shot.punch > 1 ? shot.punch : 1;
  if (ev.length === 0) {
    if (punch === 1 && flash === 0) return NO_EFFECT;
    const out: EffectFrame = { scale: Math.min(punch, KEYED_CAP) };
    if (flash > 0) out.flash = flash;
    return out;
  }
  let e = ev[0];
  for (const x of ev) if (t >= x.start) e = x;
  const out: EffectFrame = { scale: 1 };
  if (e.keys && e.keys.length) {
    const k = keyAt(e.keys, t);
    out.scale = Math.min(Math.max(1, k.scale), KEYED_CAP);
    // the window as the engine keyed it, kept inside the picture at this scale
    const half = 0.5 / out.scale;
    const x = Math.min(Math.max(k.x, half), 1 - half);
    const y = Math.min(Math.max(k.y, half), 1 - half);
    if (Math.abs(x - 0.5) > 1e-9) out.x = x;
    if (Math.abs(y - 0.5) > 1e-9) out.y = y;
  } else {
    out.scale = Math.min(motionScaleAt(e, t), SCALE_CAP);
  }
  if (flash > 0) out.flash = flash;
  if (out.scale === 1 && out.x === undefined && out.y === undefined && out.flash === undefined) return NO_EFFECT;
  return out;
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

/** The motion styles on a cut, each once, in a fixed order (punch-in first, the drop-in last). */
const STYLE_ORDER: MotionStyle[] = ["punch", "aim", "pan", "snap", "pulse", "whip", "flash"];
export function motionStyles(shot: Pick<Shot, "effects" | "punch"> | null): MotionStyle[] {
  if (!shot) return [];
  const have = new Set<MotionStyle>();
  if (shot.punch != null) have.add("punch");
  for (const e of shot.effects) if (e.kind === "motion" && e.style) have.add(e.style);
  return STYLE_ORDER.filter((s) => have.has(s));
}

/** Each style in a few words, for names, tooltips and the inspector line. */
export const STYLE_WORDS: Record<MotionStyle, string> = {
  punch: "punch-in",
  aim: "aimed at the DJ",
  pan: "slow pan",
  snap: "snap zoom",
  pulse: "beat pulse",
  whip: "whip",
  flash: "flash",
};

/** A small mark per style on the Motion row (one meaning each; the words are the name and tooltip). */
export const STYLE_GLYPH: Record<MotionStyle, string> = {
  punch: "⊡",
  aim: "◎",
  pan: "↔",
  snap: "⤢",
  pulse: "≈",
  whip: "»",
  flash: "✦",
};

/** "Motion (zoom in)", "Motion (zoom in, out from the drop)", "Motion (zoom in, slow pan)": the name the inspector line and the lane's accessible name use. */
export function effectLabels(shot: Shot | null): string[] {
  const evs = motionEvents(shot);
  const split = evs.length > 1 ? ", out from the drop" : "";
  // a punch-in held still, or a pan at one scale, zooms neither way
  const flat = evs.every((e) => Math.abs((e.scale_from ?? 1) - (e.scale_to ?? 1)) < 1e-9);
  const dir = flat ? null : motionDirection(shot);
  const styles = motionStyles(shot).map((s) => STYLE_WORDS[s]);
  return effectsAt(shot).map(() => {
    const parts = [dir ? `zoom ${dir}${split}` : null, ...styles].filter(Boolean);
    return `Motion (${parts.join(", ") || "flash"})`;
  });
}

/**
 * Areas: a part of a camera's picture with light of its own. Each has a table, mixed in by a mask. The export draws the
 * same (engine/src/boothsync/areas.py): change both. Places are shares of the camera's whole picture.
 */
import type { Area, AreaShape, Grade, GradeLight } from "../api/types";

export const NEW_LIGHT: GradeLight = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, saturation: 100, vibrance: 0 };

export const SHAPES: AreaShape[] = ["oval", "rectangle", "gradient"]; // by the number the engine sends
export const AREAS_MOST = 4;
/** every level's together: the set's, a camera's, a section's and a cut's */
export const DRAWN_MOST = 4 * AREAS_MOST;
const HARD = 0.01;

/** Where an area is, as the engine sends it: shape, x, y, w, h, angle, soft, outside, and where the DJ's head was then (NaN for one that stays). */
export type Place = [number, number, number, number, number, number, number, number, number, number];
const WHERE = ["x", "y", "w", "h", "angle", "soft", "outside", "follow"] as const;
export const placeOf = (a: Area): Place => [SHAPES.indexOf(a.shape), a.x, a.y, a.w, a.h, a.angle, a.soft, a.outside ? 1 : 0, a.follow?.[0] ?? NaN, a.follow?.[1] ?? NaN];
export const samePlace = (a: Place, b: Place) => a.every((v, i) => Math.abs(v - b[i]) < 1e-4 || (Number.isNaN(v) && Number.isNaN(b[i])));

/** The DJ's head through a recording, `rate` times a second: x, y, x, y… (engine: boothsync/follow.py) */
export interface Way { rate: number; points: Float32Array }
export function wayAt({ rate, points }: Way, t: number): [number, number] {
  const last = points.length / 2 - 1;
  const p = Math.min(last, Math.max(0, t * rate));
  const i = Math.floor(p);
  const j = Math.min(last, i + 1);
  return [0, 1].map((k) => points[2 * i + k] + (points[2 * j + k] - points[2 * i + k]) * (p - i)) as [number, number];
}
/** How far an area has gone with the DJ, who is at `dj` now. */
export const goneBy = (a: Pick<Area, "follow">, dj: [number, number] | null): [number, number] => (a.follow && dj ? [dj[0] - a.follow[0], dj[1] - a.follow[1]] : [0, 0]);

export const newArea = (shape: AreaShape): Area => ({ ...NEW_LIGHT, shape, x: 0.5, y: 0.5, w: 0.4, h: 0.4, angle: 0, soft: 50, outside: false });

/** Its light does nothing yet, so nothing is drawn. */
export const plainArea = (a: Area) => (Object.keys(NEW_LIGHT) as (keyof typeof NEW_LIGHT)[]).every((k) => a[k] === NEW_LIGHT[k]);

/** The one area that `to` has somewhere else, when that is all that changed: it can be moved without the engine. */
export function movedArea(from: Grade, to: Grade): [Area, Area] | null {
  if (from.areas.length !== to.areas.length) return null;
  const i = to.areas.findIndex((a, k) => a !== from.areas[k]);
  if (i < 0) return null;
  const moved: Grade = { ...from, areas: from.areas.map((a, k) => (k === i ? { ...a, ...Object.fromEntries(WHERE.map((w) => [w, to.areas[i][w]])) } : a)) };
  return JSON.stringify(moved) === JSON.stringify(to) ? [from.areas[i], to.areas[i]] : null;
}

const ease = (v: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** How much of an area is at a place of a picture `aspect` times as wide as high: what `MASK` draws, for the tests. */
export function weight([shape, ax, ay, w, h, angle, softness, outside]: Place, x: number, y: number, aspect: number): number {
  const [u, v] = [(x - ax) * aspect, y - ay];
  const [c, s] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  const [across, down] = [u * c + v * s, v * c - u * s];
  const soft = Math.max(softness / 100, HARD);
  const [p, q] = [Math.abs(across) / ((w * aspect) / 2), Math.abs(down) / (h / 2)];
  const m = shape === 2 ? 1 - ease(down / h, -0.5, 0.5) : shape === 0 ? 1 - ease(Math.hypot(p, q), 1 - soft, 1 + soft) : (1 - ease(p, 1 - soft, 1 + soft)) * (1 - ease(q, 1 - soft, 1 + soft));
  return outside ? 1 - m : m;
}

/** `weight` on the graphics chip: `where` is x, y, w, h; `how` is the shape (4 more: outside it), the angle's cosine and sine, and the softness. */
export const MASK = `
uniform vec4 where[${DRAWN_MOST}];
uniform vec4 how[${DRAWN_MOST}];
uniform float aspect;
float mask(int i, vec2 p) {
  vec4 a = where[i], b = how[i];
  bool outside = b.x > 3.5;
  float shape = outside ? b.x - 4.0 : b.x, soft = max(b.w, ${HARD.toFixed(3)});
  vec2 d = (p - a.xy) * vec2(aspect, 1.0);
  vec2 q = vec2(d.x * b.y + d.y * b.z, d.y * b.y - d.x * b.z);
  float m;
  if (shape > 1.5) m = 1.0 - smoothstep(-0.5, 0.5, q.y / a.w);
  else {
    q = abs(q) / vec2(a.z * aspect, a.w) * 2.0;
    m = shape < 0.5 ? 1.0 - smoothstep(1.0 - soft, 1.0 + soft, length(q)) : (1.0 - smoothstep(1.0 - soft, 1.0 + soft, q.x)) * (1.0 - smoothstep(1.0 - soft, 1.0 + soft, q.y));
  }
  return outside ? 1.0 - m : m;
}`;
/** `dj`: where they are now, for the ones that follow them. */
export const whereOf = (all: Place[], dj: [number, number] | null = null) =>
  new Float32Array(all.flatMap(([, x, y, w, h, , , , fx, fy]) => (dj && !Number.isNaN(fx) ? [x + dj[0] - fx, y + dj[1] - fy, w, h] : [x, y, w, h])));
export const howOf = (all: Place[]) => new Float32Array(all.flatMap(([shape, , , , , angle, soft, outside]) => [shape + 4 * outside, Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180), soft / 100]));

// ---- a shape moved by hand ----

export const LEAST = 0.02;
const MOST = 3;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const tidy = (v: number) => Math.round(v * 1e4) / 1e4;

/** Its middle may go past the picture's edge, but some of the area always stays on it to take hold of. */
export const moveTo = (a: Area, x: number, y: number): Area => {
  const past = Math.min(a.w, a.h, 2) / 4;
  return { ...a, x: tidy(clamp(x, -past, 1 + past)), y: tidy(clamp(y, -past, 1 + past)) };
};
export const sizeTo = (a: Area, w: number, h: number): Area => ({ ...a, w: tidy(clamp(w, LEAST, MOST)), h: tidy(clamp(h, LEAST, MOST)) });
/** degrees, brought round to -180 to 180 */
export const turnTo = (a: Area, angle: number): Area => ({ ...a, angle: Math.round(((((angle + 180) % 360) + 360) % 360) - 180) });
/** A place on the picture (in `box`, its size on screen) as steps across and down the shape from its middle, in the same pixels. */
export function inShape(a: Area, box: { w: number; h: number }, x: number, y: number): [number, number] {
  const [u, v] = [x - a.x * box.w, y - a.y * box.h];
  const [c, s] = [Math.cos((a.angle * Math.PI) / 180), Math.sin((a.angle * Math.PI) / 180)];
  return [u * c + v * s, v * c - u * s];
}

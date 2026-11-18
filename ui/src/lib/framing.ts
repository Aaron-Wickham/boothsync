/**
 * Vertical framing maths: the TypeScript twin of engine/src/setcut/clips_framing.py. Same constants,
 * same steps in the same order, so the app's monitor and the export draw the same window. Keep the two
 * in step: framing.test.ts runs the engine's test numbers.
 *
 * The picture is scaled by `fit` (it covers 1080 x 1920) times the clip's zoom; the window is the middle
 * 1080 sequence px of the frame. `x` is the window's centre across the picture (0 = left edge, 1 = right).
 *
 * Follow the DJ (`followPath`), in steps of one sample (1 / rate s) from t0 to t1:
 * - At t0 the person nearest the slider (`startX`) is picked and the window starts on them; with nobody
 *   at t0 it starts at the slider and takes the first person seen nearest the window.
 * - Each step the tracked person is the box nearest the last one (|dx| + |dw|) within MATCH. With none
 *   within MATCH the window keeps heading for where they were last seen for up to LOST_S; after that it
 *   holds, and takes the person nearest the window as soon as anyone is seen.
 * - The window starts moving only when the person's centre leaves the middle DEAD_ZONE of the window
 *   (in the window's own width at that time's zoom), then heads for them at MAX_SPEED picture widths per
 *   second until it is centred on them (or as close as the clamp allows), and stops.
 * - Every x is clamped with `clampX`.
 * The path keeps the first and last step, every step where the window's speed changes and one point every
 * POINT_S while moving, so straight lines between the points pass through every simulated step.
 */
import type { PeopleBox } from "../api/types";

export const WINDOW_W = 1080;
export const WINDOW_H = 1920;
/** |dx| + |dw| (picture fractions) for a box to still be the same person */
export const MATCH = 0.15;
/** seconds the person may be missing before the window holds */
export const LOST_S = 1.0;
/** middle fraction of the window the person may move in without the window following */
export const DEAD_ZONE = 0.4;
/** picture widths per second */
export const MAX_SPEED = 0.15;
/** one path point this often while moving */
export const POINT_S = 0.5;

const EPS = 1e-9;

/** (time, x) */
export type PathPoint = [number, number];

/** Scale that makes the picture cover the 1080 x 1920 frame. */
export function fit(srcW: number, srcH: number): number {
  return Math.max(WINDOW_W / srcW, WINDOW_H / srcH);
}

/** Half the window's width as a fraction of the (scaled, zoomed) picture's width. */
function halfWindow(srcW: number, srcH: number, zoom: number): number {
  return (0.5 * WINDOW_W) / (srcW * fit(srcW, srcH) * zoom);
}

/** The window centre, kept so the 1080-wide window stays inside the picture. */
export function clampX(x: number, srcW: number, srcH: number, zoom: number): number {
  const half = halfWindow(srcW, srcH, zoom);
  if (half >= 0.5) return 0.5;
  return Math.min(Math.max(x, half), 1.0 - half);
}

/** The picture's horizontal Position offset in sequence px (dy is always 0). */
export function offsetPx(x: number, srcW: number, srcH: number, zoom: number): number {
  return (0.5 - clampX(x, srcW, srcH, zoom)) * srcW * fit(srcW, srcH) * zoom;
}

/** The first box with the smallest `key` (Python's `min(..., key=...)`), or null for none. */
function minBy(boxes: PeopleBox[], key: (b: PeopleBox) => number): PeopleBox | null {
  let best: PeopleBox | null = null;
  let bestKey = Infinity;
  for (const b of boxes) {
    const k = key(b);
    if (best === null || k < bestKey) {
      best = b;
      bestKey = k;
    }
  }
  return best;
}

const nearest = (boxes: PeopleBox[], x: number) => minBy(boxes, (b) => Math.abs(b.x - x));

/**
 * (time, x) points of the window following the person nearest `startX`, from t0 to t1.
 * `samples[i]` are the boxes seen at time i / rate; `zooms(t)` is the clip's zoom at t.
 */
export function followPath(
  samples: PeopleBox[][], rate: number, t0: number, t1: number, startX: number,
  srcW: number, srcH: number, zooms: (t: number) => number,
): PathPoint[] {
  const [times, xs] = simulate(samples, rate, t0, t1, startX, srcW, srcH, zooms);
  return compress(times, xs);
}

/** The window's x at every step (t0, t0 + 1 / rate, ..., t1). Exported for the tests. */
export function simulate(
  samples: PeopleBox[][], rate: number, t0: number, t1: number, startX: number,
  srcW: number, srcH: number, zooms: (t: number) => number,
): [number[], number[]] {
  const dt = 1.0 / rate;
  const boxesAt = (t: number): PeopleBox[] => {
    const i = Math.floor(t * rate + 0.5);
    return i >= 0 && i < samples.length ? samples[i] : [];
  };

  const first = nearest(boxesAt(t0), startX);
  let tracked: [number, number] | null = first ? [first.x, first.w] : null; // (x, w) last seen
  let seenAt = t0;
  let x = clampX(first ? first.x : startX, srcW, srcH, zooms(t0));
  let moving = false;
  const times = [t0];
  const xs = [x];
  const n = Math.max(1, Math.ceil((t1 - t0) * rate - EPS));
  for (let k = 1; k <= n; k++) {
    const t = k === n ? t1 : t0 + k * dt;
    const step = t - times[times.length - 1];
    const boxes = boxesAt(t);
    let hit: PeopleBox | null = null;
    if (tracked !== null && boxes.length) {
      const [tx, tw] = tracked;
      const b = minBy(boxes, (b) => Math.abs(b.x - tx) + Math.abs(b.w - tw))!;
      if (Math.abs(b.x - tx) + Math.abs(b.w - tw) <= MATCH) hit = b;
    }
    if (hit === null && (tracked === null || t - seenAt > LOST_S + EPS)) {
      hit = nearest(boxes, x); // (re)acquire: the person nearest the window
      if (tracked !== null) moving = false; // lost for too long: hold until someone is found
    }
    if (hit !== null) {
      tracked = [hit.x, hit.w];
      seenAt = t;
    }
    const zoom = zooms(t);
    if (tracked !== null && (hit !== null || t - seenAt <= LOST_S + EPS)) {
      const target = clampX(tracked[0], srcW, srcH, zoom);
      const window = 2 * halfWindow(srcW, srcH, zoom);
      if (Math.abs(tracked[0] - x) / window > DEAD_ZONE / 2) moving = true;
      if (moving) {
        const d = target - x;
        x = Math.abs(d) <= MAX_SPEED * step ? target : x + Math.sign(d) * (MAX_SPEED * step);
        if (x === target) moving = false;
      }
    } else {
      moving = false;
    }
    x = clampX(x, srcW, srcH, zoom);
    times.push(t);
    xs.push(x);
  }
  return [times, xs];
}

/** First and last, every step where the speed changes, and a point every POINT_S while moving. */
function compress(times: number[], xs: number[]): PathPoint[] {
  const out: PathPoint[] = [[times[0], xs[0]]];
  const last = times.length - 1;
  const speed = (k: number) => (xs[k] - xs[k - 1]) / (times[k] - times[k - 1]); // over the step ending at k
  for (let k = 1; k < last; k++) {
    const into = speed(k);
    const outOf = speed(k + 1);
    const moving = into !== 0;
    if (Math.abs(into - outOf) > EPS || (moving && times[k] - out[out.length - 1][0] >= POINT_S - EPS)) {
      out.push([times[k], xs[k]]);
    }
  }
  if (last > 0) out.push([times[last], xs[last]]);
  return out;
}

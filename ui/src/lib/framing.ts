/**
 * Vertical framing maths: the TypeScript twin of engine/src/boothsync/clips_framing.py. Same constants,
 * same steps in the same order, so the app's monitor and the export draw the same window. Keep the two
 * in step: framing.test.ts runs the engine's test numbers.
 *
 * The picture is scaled by `fit` (it covers 1080 x 1920) times the clip's zoom; the window is the middle
 * 1080 sequence px of the frame. `x` is the window's centre across the picture (0 = left edge, 1 = right).
 *
 * Follow the DJ (`followPath`), in steps of one sample (1 / rate s) from t0 to t1:
 * - The DJ's spot is `djSpot` over the whole recording (the engine's footage.dj_spot): where the largest
 *   person stands all set long, and how tall they are. Only boxes at least PRESENT_CONF sure (the same bar
 *   the cut uses for "someone is there") and at least DJ_SIZE of the DJ's height count at all: someone
 *   further back (a friend leaning in at the side, the crowd behind) is never followed.
 * - The DJ is, of those boxes, the one nearest the spot (not the one nearest the slider or the window).
 * - At t0 the window starts on the DJ; with no such box at t0 it starts at the slider (`startX`) and takes
 *   the DJ as soon as they are seen.
 * - Each step the tracked person is the box nearest the last one (|dx| + |dw|) within MATCH. With none
 *   within MATCH the window follows them for up to LOST_S; after that it starts no new move, finishes the
 *   one under way at where they were last seen and holds there, and takes the DJ again (the box nearest
 *   their spot, as above) as soon as they are seen.
 * - The window follows the person's head: their face (or body pose's head) where the people check found it
 *   (`fx`), else their box's centre.
 * - The window starts moving only when the person's head leaves the middle DEAD_ZONE of the window (in the
 *   window's own width at that time's zoom), then heads for them on an eased path until it is centred on them
 *   (or as close as the clamp allows), and stops: from rest it speeds up by ACCEL picture widths per second
 *   each second, never past MAX_SPEED, and slows as it closes in (never faster than the distance left over
 *   EASE_S), settling once within SETTLE of the target. Turning back starts again from rest.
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
/** picture widths per second, per second: from rest to MAX_SPEED in half a second */
export const ACCEL = 0.3;
/** closing in, the window moves no faster than the distance left over this many seconds */
export const EASE_S = 0.5;
/** picture widths: this close, the window is on the target */
export const SETTLE = 0.002;
/** one path point this often while moving */
export const POINT_S = 0.5;
/** a person box at least this sure counts (engine footage.PRESENT_CONF) */
export const PRESENT_CONF = 0.5;
/** a box under this share of the DJ's usual height is someone further back (engine footage.DJ_SIZE) */
export const DJ_SIZE = 0.6;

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

/** Where across the picture the person's head is: the face's (or body pose's head) centre, else the box's. */
export function headX(b: PeopleBox): number {
  const fx = (b as PeopleBox & { fx?: number | null }).fx;
  return fx !== undefined && fx !== null ? fx : b.x;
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

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const spots = new WeakMap<PeopleBox[][], [number, number] | null>();

/**
 * (centre across, height) of the DJ in a recording (engine footage.dj_spot): the median of the largest sure
 * person in each sample; null when nobody is seen. Kept per samples array (it is read on every cut).
 */
export function djSpot(samples: PeopleBox[][]): [number, number] | null {
  const had = spots.get(samples);
  if (had !== undefined) return had;
  const xs: number[] = [];
  const hs: number[] = [];
  for (const s of samples) {
    let best: PeopleBox | null = null;
    for (const b of s) if (b.conf >= PRESENT_CONF && (best === null || b.w * b.h > best.w * best.h)) best = b;
    if (best) {
      xs.push(best.x);
      hs.push(best.h);
    }
  }
  const spot: [number, number] | null = xs.length ? [median(xs), median(hs)] : null;
  spots.set(samples, spot);
  return spot;
}

/** The boxes that can be the DJ's at all: sure ones, at least DJ_SIZE of the DJ's height. */
function people(boxes: PeopleBox[], spot: [number, number] | null): PeopleBox[] {
  if (spot === null) return [];
  return boxes.filter((b) => b.conf >= PRESENT_CONF && b.h >= DJ_SIZE * spot[1]);
}

/** The DJ among `boxes` (`people`): the one nearest their spot. */
function dj(boxes: PeopleBox[], spot: [number, number] | null): PeopleBox | null {
  if (spot === null) return null;
  const sx = spot[0];
  return minBy(boxes, (b) => Math.abs(b.x - sx));
}

/**
 * (time, x) points of the window following the DJ from t0 to t1, starting at `startX` when the DJ isn't
 * there. `samples[i]` are the boxes seen at time i / rate over the whole recording (the DJ's spot is read
 * from all of them); `zooms(t)` is the clip's zoom at t.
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
  const spot = djSpot(samples);
  const boxesAt = (t: number): PeopleBox[] => {
    const i = Math.floor(t * rate + 0.5);
    return i >= 0 && i < samples.length ? people(samples[i], spot) : [];
  };

  const first = dj(boxesAt(t0), spot);
  let tracked: [number, number, number] | null = first ? [first.x, first.w, headX(first)] : null; // (x, w, head) last seen
  let seenAt = t0;
  let x = clampX(first ? headX(first) : startX, srcW, srcH, zooms(t0));
  let moving = false;
  let speed = 0;
  let heading = 0;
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
      hit = dj(boxes, spot); // (re)acquire: the DJ, the box nearest their spot (not whoever is nearest the window)
      if (tracked !== null && hit !== null) moving = false; // found again after a long loss: a new move starts from rest
    }
    if (hit !== null) {
      tracked = [hit.x, hit.w, headX(hit)];
      seenAt = t;
    }
    const zoom = zooms(t);
    const following = tracked !== null && (hit !== null || t - seenAt <= LOST_S + EPS);
    // lost: the move under way ends where they were last seen
    if (tracked !== null && (following || moving)) {
      const target = clampX(tracked[2], srcW, srcH, zoom);
      const window = 2 * halfWindow(srcW, srcH, zoom);
      if (following && Math.abs(tracked[2] - x) / window > DEAD_ZONE / 2) moving = true;
      if (moving) {
        const d = target - x;
        const dir = d < 0 || Object.is(d, -0) ? -1 : 1; // Python's math.copysign(1.0, d)
        if (dir !== heading) {
          speed = 0; // a turn starts from rest
          heading = dir;
        }
        speed = Math.min(speed + ACCEL * step, MAX_SPEED, Math.abs(d) / EASE_S);
        x = Math.abs(d) - speed * step <= SETTLE ? target : x + dir * (speed * step);
        if (x === target) {
          moving = false;
          speed = 0;
          heading = 0;
        }
      }
    } else {
      moving = false;
    }
    if (!moving) {
      speed = 0;
      heading = 0;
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

/**
 * Vertical framing maths: the TypeScript twin of engine/src/boothsync/clips_framing.py. Same constants,
 * same steps in the same order, so the app's monitor and the export draw the same window. Keep the two
 * in step: framing.test.ts runs paths the engine worked out (framing.paths.json).
 *
 * The picture is scaled by `fit` (it covers 1080 x 1920) times the clip's zoom; the window is the middle
 * 1080 sequence px of the frame. `x` is the window's centre across the picture (0 = left edge, 1 = right).
 *
 * Who the DJ is comes from the engine (`PeopleSamples.track`). Following them (`followPath`), one cut at a
 * time, in steps of about STEP_S:
 * - The window's centre stays within half of ZONE of the window's width of the DJ's head. Where the DJ isn't
 *   seen it may be anywhere.
 * - If one place keeps the head within the middle SAFE of the window for the whole cut, it stays there.
 * - Otherwise it takes the shortest way that keeps to those bounds: still while it can be, then straight,
 *   starting before the DJ gets there because the whole cut is known. Holds of HOLD_S or more are centred on
 *   the DJ, and corners are rounded over EASE_S.
 * - While they cross the picture, not just sway in place, the zone gets smaller the further they go (TRAVEL), so
 *   the window sets off sooner and keeps up.
 * - When the DJ leaves by the side of the picture, the window waits there and sets off in time to be where they
 *   are seen again.
 * - Last, the head is kept within the middle SAFE of the window, before any speed limit.
 * - With nobody seen in the whole cut it holds where they were seen within NEAR_S of it, else at the slider.
 */
import type { DjSeen } from "../api/types";

export const WINDOW_W = 1080;
export const WINDOW_H = 1920;
/** width, height: a vertical clip's, unless its shape is another (the engine's `cut_frame`) */
export type FrameSize = readonly [number, number];
export const CLIP_FRAME: FrameSize = [WINDOW_W, WINDOW_H];
/** middle fraction of the window the head may move in without the window following: the narrowest that keeps it under MAX_SPEED */
export const ZONES = [0.3, 0.4, 0.5];
/** the head never leaves this middle fraction of the window */
export const SAFE = 0.6;
/** picture widths the head goes in TRAVEL_S: past the first the zone gets smaller, down to TRAVEL_ZONE of it at the second */
export const TRAVEL = [0.05, 0.15];
export const TRAVEL_ZONE = 0.3;
/** measured over this long around each step */
export const TRAVEL_S = 1.0;
/** picture widths per second */
export const MAX_SPEED = 0.35;
/** a change of speed is spread over about this long */
export const EASE_S = 0.7;
/** a hold at least this long is centred on the DJ */
export const HOLD_S = 1.5;
/** nobody seen in the cut: where they were this long before or after it still counts */
export const NEAR_S = 3.0;
/** the path is worked out in steps of about this */
export const STEP_S = 0.1;
/** picture widths a dropped point may be off the straight line */
export const TOLERANCE = 0.0004;

const EPS = 1e-9;

/** (time, x) */
export type PathPoint = [number, number];
export type Track = (DjSeen | null)[];

/** Scale that makes the picture cover the frame. */
export function fit(srcW: number, srcH: number, frame = CLIP_FRAME): number {
  return Math.max(frame[0] / srcW, frame[1] / srcH);
}

/** Half the window's width as a fraction of the (scaled, zoomed) picture's width. */
export function halfWindow(srcW: number, srcH: number, zoom: number, frame = CLIP_FRAME): number {
  return (0.5 * frame[0]) / (srcW * fit(srcW, srcH, frame) * zoom);
}

/** The window centre, kept so the window stays inside the picture. */
export function clampX(x: number, srcW: number, srcH: number, zoom: number, frame = CLIP_FRAME): number {
  const half = halfWindow(srcW, srcH, zoom, frame);
  if (half >= 0.5) return 0.5;
  return Math.min(Math.max(x, half), 1.0 - half);
}

/** The picture's horizontal Position offset in sequence px (dy is always 0). */
export function offsetPx(x: number, srcW: number, srcH: number, zoom: number, frame = CLIP_FRAME): number {
  return (0.5 - clampX(x, srcW, srcH, zoom, frame)) * srcW * fit(srcW, srcH, frame) * zoom;
}

/** The DJ at recording time t (their head and box, straight between the samples around it), or null while they aren't seen. */
export function djAt(track: Track, rate: number, t: number): DjSeen | null {
  const p = t * rate;
  const i = Math.floor(p + EPS);
  const a = track[i] ?? null;
  const b = track[i + 1] ?? null;
  if (a === null) return b === null || p - i < 0.5 ? null : b;
  if (b === null) return p - i < 0.5 + EPS ? a : null;
  const u = Math.max(0, p - i);
  return a.map((v, k) => v + (b[k] - v) * u) as DjSeen;
}

/** (time, x) points of the window following the DJ from t0 to t1. `track[i]` is the DJ at i / rate; `zooms(t)` the clip's zoom at t. */
export function followPath(
  track: Track, rate: number, t0: number, t1: number, startX: number,
  srcW: number, srcH: number, zooms: (t: number) => number, frame = CLIP_FRAME,
): PathPoint[] {
  const [times, xs] = plan(track, rate, t0, t1, startX, srcW, srcH, zooms, frame);
  return compress(times, xs);
}

/** The window's x at every step from t0 to t1. */
function plan(
  track: Track, rate: number, t0: number, t1: number, startX: number,
  srcW: number, srcH: number, zooms: (t: number) => number, frame = CLIP_FRAME,
): [number[], number[]] {
  const n = Math.max(1, Math.ceil((t1 - t0) / STEP_S - EPS));
  const dt = (t1 - t0) / n;
  const times = Array.from({ length: n + 1 }, (_, k) => (k === n ? t1 : t0 + k * dt));
  const halves = times.map((t) => Math.min(0.5, halfWindow(srcW, srcH, zooms(t), frame)));
  const heads = times.map((t) => djAt(track, rate, t)?.[0] ?? null);
  const keep = (x: number, k: number) => Math.min(Math.max(x, halves[k]), 1.0 - halves[k]); // inside the picture
  const bounds = (zone: number, rooms: number[]): [number[], number[]] => [
    heads.map((h, k) => (h !== null ? keep(h - zone * halves[k] * rooms[k], k) : halves[k])),
    heads.map((h, k) => (h !== null ? keep(h + zone * halves[k] * rooms[k], k) : 1.0 - halves[k])),
  ];

  const seen = heads.filter((h): h is number => h !== null);
  if (!seen.length) {
    const x = near(track, rate, t0, t1) ?? startX;
    return [times, times.map((_, k) => keep(x, k))];
  }
  const [safeLo, safeHi] = bounds(SAFE, heads.map(() => 1.0));
  if (Math.max(...safeLo) <= Math.min(...safeHi)) { // one place does for the whole cut
    const x = Math.min(Math.max((Math.min(...seen) + Math.max(...seen)) / 2, Math.max(...safeLo)), Math.min(...safeHi));
    return [times, times.map(() => x)];
  }
  const rooms = roomsFor(heads, dt);
  const waiting = waits(heads, halves, dt);
  let xs: number[] = [];
  for (const zone of ZONES) {
    const [lo, hi] = bounds(zone, rooms);
    for (const [k, x] of waiting) [lo[k], hi[k]] = [keep(x - zone * halves[k], k), keep(x + zone * halves[k], k)];
    xs = centred(taut(lo, hi), lo, hi, heads, dt);
    if (speed(xs, dt) <= MAX_SPEED) break;
  }
  xs = eased(xs, Math.max(1, Math.floor(EASE_S / dt / 2 + 0.5)));
  return [times, xs.map((x, k) => Math.min(Math.max(x, safeLo[k]), safeHi[k]))];
}

/** The share of the zone the head may use at every step: all of it, less the further it goes in the TRAVEL_S around the step. */
function roomsFor(heads: (number | null)[], dt: number): number[] {
  const r = Math.max(1, Math.floor(TRAVEL_S / dt / 2 + 0.5));
  const n = heads.length - 1;
  return heads.map((_, k) => {
    const a = heads[Math.max(0, k - r)];
    const b = heads[Math.min(n, k + r)];
    const far = a === null || b === null ? 0.0 : Math.abs(b - a);
    return 1.0 - (1.0 - TRAVEL_ZONE) * Math.min(Math.max((far - TRAVEL[0]) / (TRAVEL[1] - TRAVEL[0]), 0.0), 1.0);
  });
}

/**
 * [step, x] of where the DJ is taken to be while nobody sees them, until the window has to set off for where they are
 * seen again: where they were (they ducked, or something hides them), or past the side they left the picture by.
 */
function waits(heads: (number | null)[], halves: number[], dt: number): [number, number][] {
  const out: [number, number][] = [];
  let last = -1;
  heads.forEach((h, k) => {
    if (h === null) return;
    const was = last >= 0 ? heads[last] : null;
    if (was !== null && k - last > 1) {
      const place = was < halves[last] ? 0.0 : was > 1.0 - halves[last] ? 1.0 : was;
      const there = Math.min(Math.max(h, halves[k]), 1.0 - halves[k]);
      for (let j = last + 1; j < k; j++) {
        const x = Math.min(Math.max(place, halves[j]), 1.0 - halves[j]);
        if ((k - j) * dt < Math.abs(there - x) / (MAX_SPEED / 2) + EASE_S) break;
        out.push([j, place]);
      }
    }
    last = k;
  });
  return out;
}

/** The head seen nearest the cut, within NEAR_S before or after it. */
function near(track: Track, rate: number, t0: number, t1: number): number | null {
  const a = Math.floor(t0 * rate);
  const b = Math.ceil(t1 * rate);
  for (let d = 1; d <= Math.floor(NEAR_S * rate); d++) {
    for (const i of [a - d, b + d]) {
      const s = track[i];
      if (s) return s[0];
    }
  }
  return null;
}

function speed(xs: number[], dt: number): number {
  let top = 0;
  for (let k = 1; k < xs.length; k++) top = Math.max(top, Math.abs(xs[k] - xs[k - 1]));
  return dt > 0 ? top / dt : 0;
}

/** Where a string free to start anywhere starts: it holds still as long as it can, at the side it leaves by. */
function start(lo: number[], hi: number[]): number {
  let a = lo[0];
  let b = hi[0];
  for (let k = 0; k < lo.length; k++) {
    if (lo[k] > b) return b;
    if (hi[k] < a) return a;
    a = Math.max(a, lo[k]);
    b = Math.min(b, hi[k]);
  }
  return (a + b) / 2;
}

/** The shortest way with lo[k] <= x[k] <= hi[k]: straight lines that only bend where they touch a bound. */
function taut(lo: number[], hi: number[]): number[] {
  const n = lo.length - 1;
  const end = start([...lo].reverse(), [...hi].reverse());
  const out = [start(lo, hi)];
  let i = 0;
  let x = out[0];
  while (i < n) {
    let low = -Infinity; // the slopes that still clear every bound so far
    let high = Infinity;
    let atLow = i;
    let atHigh = i;
    let bend = n;
    let slope = (end - x) / (n - i);
    for (let j = i + 1; j <= n; j++) {
      const a = ((j === n ? end : lo[j]) - x) / (j - i);
      const b = ((j === n ? end : hi[j]) - x) / (j - i);
      if (a > high) {
        [bend, slope] = [atHigh, high];
        break;
      }
      if (b < low) {
        [bend, slope] = [atLow, low];
        break;
      }
      if (a >= low) [low, atLow] = [a, j];
      if (b <= high) [high, atHigh] = [b, j];
    }
    for (let k = i + 1; k <= bend; k++) out.push(x + slope * (k - i));
    i = bend;
    x = out[bend];
  }
  return out;
}

/** The same way with every hold of HOLD_S or more moved to the middle of where the DJ is during it, and pulled tight again. */
function centred(xs: number[], lo0: number[], hi0: number[], heads: (number | null)[], dt: number): number[] {
  const lo = [...lo0];
  const hi = [...hi0];
  const n = xs.length - 1;
  const ease = Math.ceil(EASE_S / dt);
  let moved = false;
  let a = 0;
  while (a < n) {
    let b = a;
    while (b < n && Math.abs(xs[b + 1] - xs[b]) <= 1e-7) b++;
    if ((b - a) * dt >= HOLD_S) {
      const i = a === 0 ? a : a + ease; // leave room for the move into it, and out of it
      const j = b === n ? b : b - ease;
      if (i <= j) {
        const inside = heads.slice(i, j + 1).filter((h): h is number => h !== null);
        const low = Math.max(...lo.slice(i, j + 1));
        const high = Math.min(...hi.slice(i, j + 1));
        if (inside.length && low <= high) {
          const x = Math.min(Math.max((Math.min(...inside) + Math.max(...inside)) / 2, low), high);
          lo.fill(x, i, j + 1);
          hi.fill(x, i, j + 1);
          moved = true;
        }
      }
    }
    a = Math.max(b, a + 1);
  }
  return moved ? taut(lo, hi) : xs;
}

/** Two passes of a running mean over 2r + 1 steps, the ends carried on straight: corners become curves. */
function eased(xs: number[], r: number): number[] {
  const n = xs.length - 1;
  const at = (v: number[], k: number) =>
    k < 0 ? 2 * v[0] - v[Math.min(n, -k)] : k > n ? 2 * v[n] - v[Math.max(0, 2 * n - k)] : v[k];
  for (let pass = 0; pass < 2; pass++) {
    const v = xs;
    xs = v.map((_, k) => {
      let sum = 0;
      for (let d = -r; d <= r; d++) sum += at(v, k + d);
      return sum / (2 * r + 1);
    });
  }
  return xs;
}

/** The first and last step, and as few between as keep every step within TOLERANCE of the straight line. */
function compress(times: number[], xs: number[]): PathPoint[] {
  const out: PathPoint[] = [[times[0], xs[0]]];
  const last = times.length - 1;
  let a = 0;
  while (a < last) {
    let b = a + 1;
    let low = -Infinity; // the slopes from a that pass near enough to every step so far
    let high = Infinity;
    while (b < last) {
      low = Math.max(low, (xs[b] - TOLERANCE - xs[a]) / (times[b] - times[a]));
      high = Math.min(high, (xs[b] + TOLERANCE - xs[a]) / (times[b] - times[a]));
      const slope = (xs[b + 1] - xs[a]) / (times[b + 1] - times[a]);
      if (slope < low || slope > high) break;
      b++;
    }
    out.push([times[b], xs[b]]);
    a = b;
  }
  return out;
}

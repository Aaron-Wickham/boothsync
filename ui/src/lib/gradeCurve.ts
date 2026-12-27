/** A colour curve as the engine draws it (boothsync/grade_tools.py curve_at): smooth through its points, never past them. */
export type Point = [number, number];

export const STRAIGHT: Point[] = [[0, 0], [1, 1]];
export const CURVE_MAX = 16;
/** the nearest two points may stand to each other, across */
export const CURVE_GAP = 0.02;

/** The curve at `x` (monotone cubic, as scipy's PchipInterpolator). */
export function curveAt(points: Point[], x: number): number {
  const n = points.length;
  if (x <= points[0][0]) return points[0][1];
  if (x >= points[n - 1][0]) return points[n - 1][1];
  const h = points.slice(1).map((p, i) => p[0] - points[i][0]);
  const m = points.slice(1).map((p, i) => (p[1] - points[i][1]) / h[i]);
  const end = (h0: number, h1: number, m0: number, m1: number) => {
    const d = ((2 * h0 + h1) * m0 - h0 * m1) / (h0 + h1);
    if (Math.sign(d) !== Math.sign(m0)) return 0;
    return Math.sign(m0) !== Math.sign(m1) && Math.abs(d) > 3 * Math.abs(m0) ? 3 * m0 : d;
  };
  const slope = (i: number) => {
    if (n === 2) return m[0];
    if (i === 0) return end(h[0], h[1], m[0], m[1]);
    if (i === n - 1) return end(h[n - 2], h[n - 3], m[n - 2], m[n - 3]);
    if (m[i - 1] * m[i] <= 0) return 0;
    const [a, b] = [2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]];
    return (a + b) / (a / m[i - 1] + b / m[i]);
  };
  let k = 0;
  while (x > points[k + 1][0]) k++;
  const t = (x - points[k][0]) / h[k];
  const [t2, t3] = [t * t, t * t * t];
  return (2 * t3 - 3 * t2 + 1) * points[k][1] + (t3 - 2 * t2 + t) * h[k] * slope(k) + (3 * t2 - 2 * t3) * points[k + 1][1] + (t3 - t2) * h[k] * slope(k + 1);
}

/** A curve over the hues has no ends: it goes round. Six points to begin with, all in the middle: no change. */
export const NO_HUES: Point[] = Array.from({ length: 6 }, (_, i) => [i / 6, 0.5]);
/** It at hue `x` (0 to 1), as the engine draws it (grade_tools.py hue_curve). */
export const hueCurveAt = (points: Point[], x: number) => curveAt([-1, 0, 1].flatMap((k) => points.map(([a, b]): Point => [a + k, b])), x);

export const isStraight = (points: Point[] | undefined) => !points || (points.length === 2 && points.every(([x, y], i) => x === i && y === i));

/** A point put on the curve at `x`; null where one is already, or there are enough. Its place is returned with the points. */
export function addPoint(points: Point[], x: number, y = curveAt(points, x), round = false): { points: Point[]; at: number } | null {
  if (points.length >= CURVE_MAX || points.some((p) => Math.abs(p[0] - x) < CURVE_GAP || (round && 1 - Math.abs(p[0] - x) < CURVE_GAP))) return null;
  const at = points.findIndex((p) => p[0] > x);
  const i = at < 0 ? points.length : at;
  return { points: [...points.slice(0, i), [x, y], ...points.slice(i)], at: i };
}

/** Point `i` moved, kept between its neighbours and inside the picture's values. */
export function movePoint(points: Point[], i: number, x: number, y: number, round = false): Point[] {
  const last = points.length - 1;
  const lo = i > 0 ? points[i - 1][0] + CURVE_GAP : round ? Math.max(0, points[last][0] - 1 + CURVE_GAP) : 0;
  const hi = i < last ? points[i + 1][0] - CURVE_GAP : round ? Math.min(1, points[0][0] + 1 - CURVE_GAP) : 1;
  const to: Point = [Math.min(hi, Math.max(lo, x)), Math.min(1, Math.max(0, y))];
  return points.map((p, k) => (k === i ? to : p));
}

/** Without point `i`; the ends stay, or on one that goes round the last two. */
export const removePoint = (points: Point[], i: number, round = false): Point[] => ((round ? points.length <= 2 : i === 0 || i === points.length - 1) ? points : points.filter((_, k) => k !== i));

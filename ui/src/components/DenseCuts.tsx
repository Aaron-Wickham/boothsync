import { useEffect, useRef } from "react";
import { prepare, token } from "../lib/canvas";
import { useCanvasSize } from "./CheckPointStrip";

/**
 * Far zoom (audit U4): with hundreds of cuts a few pixels wide, the Cuts and Motion rows draw them on one
 * canvas instead of mounting a button per cut. The selected cut (the row's one tab stop) stays a real
 * button over it, so the keyboard, screen readers and the right-click menu still reach it.
 */

/** In view, more cuts than this… */
const DENSE_MIN = 60;
/** …narrower than this on average (px): drawn, not mounted. */
export const DENSE_PX = 8;

export const isDense = (count: number, widthPx: number): boolean => widthPx > 0 && count > DENSE_MIN && widthPx / count < DENSE_PX;

/** "var(--cam-1)" read from the element's style; anything else as it is. */
function colourOf(el: Element, c: string, cache: Map<string, string>): string {
  let v = cache.get(c);
  if (v === undefined) {
    const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
    v = m ? token(el, m[1]) || c : c;
    cache.set(c, v);
  }
  return v;
}

/** Cuts narrower than this on average (px) can't be read one by one: the row draws the set's shape instead. */
export const SKYLINE_PX = 3;
/** One column of the skyline (px). */
const SKY_COL = 5;
/** The cameras' colours let the row's ground through: the picture and the playhead stay the brightest things. */
const SKY_ALPHA = 0.6;

export const isSkyline = (shots: { width: number }[]): boolean => {
  if (shots.length < 2) return false;
  let w = 0;
  for (const s of shots) w += s.width;
  return w / shots.length < SKYLINE_PX;
};

/**
 * The whole set at a glance, where single cuts would be a barcode: one column every few pixels, as tall as the
 * cutting is fast there (the fastest column fills the row) and split into the cameras' share of that stretch.
 * So a drop stands up, a breakdown sits low, and a stretch that is all one camera is one colour.
 */
export function skyline(shots: { left: number; width: number; color: string }[], widthPx: number, col = SKY_COL): { x: number; pace: number; shares: [string, number][] }[] {
  const n = Math.max(1, Math.ceil(widthPx / col));
  const cuts = new Array<number>(n).fill(0);
  const share = Array.from({ length: n }, () => new Map<string, number>());
  for (const s of shots) {
    const a = Math.max(0, s.left);
    const b = Math.min(widthPx, s.left + s.width);
    if (b <= a) continue;
    cuts[Math.min(n - 1, Math.floor(a / col))] += 1;
    for (let i = Math.floor(a / col); i < n && i * col < b; i++) {
      const part = Math.min(b, (i + 1) * col) - Math.max(a, i * col);
      if (part > 0) share[i].set(s.color, (share[i].get(s.color) ?? 0) + part);
    }
  }
  const most = Math.max(1, ...cuts);
  return cuts.map((c, i) => {
    const total = [...share[i].values()].reduce((x, y) => x + y, 0);
    // a column no cut starts in is still inside one long shot: it shows, at the lowest height
    return { x: i * col, pace: total > 0 ? Math.max(c, 0.5) / most : 0, shares: total > 0 ? [...share[i]].map(([k, v]) => [k, v / total] as [string, number]) : [] };
  });
}

function drawSkyline(ctx: CanvasRenderingContext2D, shots: DenseShot[], widthPx: number, h: number, colour: (c: string) => string, line: string) {
  const floor = Math.min(6, h / 4);
  for (const c of skyline(shots, widthPx)) {
    if (!c.shares.length) continue;
    const tall = floor + (h - floor) * Math.min(1, c.pace);
    let y = h;
    for (const [col, part] of c.shares.sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      const ph = tall * part;
      ctx.fillStyle = colour(col);
      ctx.globalAlpha = SKY_ALPHA;
      ctx.fillRect(c.x, y - ph, SKY_COL - 1, ph);
      y -= ph;
    }
  }
  ctx.globalAlpha = 1;
  // the ground the columns stand on
  ctx.fillStyle = line;
  ctx.fillRect(0, h - 1, widthPx, 1);
}

export interface DenseShot {
  left: number;
  width: number;
  color: string;
  locked: boolean;
  /** the next piece continues this cut (the same camera's next file): no seam after it */
  joined?: boolean;
}

/** The Cuts row's cuts as tinted blocks with their camera edge along the top, as the buttons draw them. */
export function DenseShots({ shots, widthPx }: { shots: DenseShot[]; widthPx: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(ref); // the row is dragged taller or shorter: drawn again at its height
  useEffect(() => {
    const c = ref.current;
    const box = c?.parentElement;
    if (!c || !box) return;
    const p = prepare(c, widthPx, box.clientHeight);
    if (!p) return;
    const { ctx, h } = p;
    const cache = new Map<string, string>();
    const base = token(box, "--surface-2");
    const lock = token(box, "--text-muted");
    const edge = Number.parseFloat(token(box, "--shot-edge")) || 3;
    const tint = (Number.parseFloat(token(box, "--shot-tint")) || 22) / 100;
    if (isSkyline(shots)) {
      drawSkyline(ctx, shots, widthPx, h, (c) => colourOf(box, c, cache), token(box, "--border-strong"));
      return;
    }
    for (const s of shots) {
      const w = Math.max(1, s.width - (s.width > 2 && !s.joined ? 1 : 0)); // a 1px seam between cuts once there is room
      const col = colourOf(box, s.color, cache);
      ctx.globalAlpha = 1;
      ctx.fillStyle = base;
      ctx.fillRect(s.left, 0, w, h);
      ctx.globalAlpha = tint;
      ctx.fillStyle = col;
      ctx.fillRect(s.left, 0, w, h);
      ctx.globalAlpha = 1;
      ctx.fillRect(s.left, 0, w, edge);
      if (s.locked) {
        ctx.fillStyle = lock;
        ctx.fillRect(s.left, h - 2, w, 2);
      }
    }
  }, [shots, widthPx, size]);
  return <canvas ref={ref} className="dense-cuts" aria-hidden="true" />;
}

export interface DenseWedge {
  left: number;
  width: number;
  /** the cut's Motion has a style (aim, pan, snap, pulse, whip, flash): a small dot at its top */
  styled?: boolean;
  pieces: { left: number; width: number; height: number; dir: "in" | "out" }[];
}

/** The Motion row's wedges: rising for a zoom in, falling for a zoom out, their height the zoom size. */
export function DenseWedges({ wedges, widthPx }: { wedges: DenseWedge[]; widthPx: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(ref); // the row is dragged taller or shorter: drawn again at its height
  useEffect(() => {
    const c = ref.current;
    const box = c?.parentElement;
    if (!c || !box) return;
    const p = prepare(c, widthPx, box.clientHeight);
    if (!p) return;
    const { ctx, h } = p;
    // --fx-mark is --text-muted at 55%: drawn as that, so the canvas never has to read a color-mix()
    ctx.fillStyle = token(box, "--text-muted");
    ctx.globalAlpha = 0.55;
    for (const w of wedges) if (w.styled && w.width >= 3) ctx.fillRect(w.left + Math.max(0, (w.width - 2) / 2), 1, Math.min(2, w.width), 2);
    for (const w of wedges)
      for (const pc of w.pieces) {
        if (pc.height <= 0) continue;
        const x0 = w.left + pc.left * w.width;
        const x1 = x0 + pc.width * w.width;
        const top = h - Math.max(3, h * Math.max(0.08, pc.height));
        ctx.beginPath();
        if (pc.dir === "in") {
          ctx.moveTo(x0, h);
          ctx.lineTo(x1, top);
          ctx.lineTo(x1, h);
        } else {
          ctx.moveTo(x0, top);
          ctx.lineTo(x1, h);
          ctx.lineTo(x0, h);
        }
        ctx.closePath();
        ctx.fill();
      }
  }, [wedges, widthPx, size]);
  return <canvas ref={ref} className="dense-cuts" aria-hidden="true" />;
}

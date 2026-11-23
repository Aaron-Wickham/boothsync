import { useEffect, useRef } from "react";
import { prepare, token } from "../lib/canvas";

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

export interface DenseShot {
  left: number;
  width: number;
  color: string;
  locked: boolean;
  /** a punch-in: a small muted mark under its camera edge */
  punch?: boolean;
}

/** The Cuts row's cuts as tinted blocks with their camera edge along the top, as the buttons draw them. */
export function DenseShots({ shots, widthPx }: { shots: DenseShot[]; widthPx: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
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
    for (const s of shots) {
      const w = Math.max(1, s.width - (s.width > 2 ? 1 : 0)); // a 1px seam between cuts once there is room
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
      if (s.punch && w >= 3) {
        ctx.fillStyle = lock;
        ctx.fillRect(s.left + Math.max(0, (w - 2) / 2), edge + 2, Math.min(2, w), 2);
      }
    }
  }, [shots, widthPx]);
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
  }, [wedges, widthPx]);
  return <canvas ref={ref} className="dense-cuts" aria-hidden="true" />;
}

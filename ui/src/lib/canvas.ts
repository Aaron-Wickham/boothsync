/**
 * Canvas helpers. jsdom has no 2D context, so `prepare` returns null there and components draw
 * nothing; their logic lives in pure functions that are tested on their own.
 */
export interface Prepared {
  ctx: CanvasRenderingContext2D;
  /** CSS pixels */
  w: number;
  h: number;
}

/** Size the backing store for devicePixelRatio and scale the context so drawing uses CSS pixels. */
export function prepare(canvas: HTMLCanvasElement, cssW: number, cssH: number): Prepared | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(cssW));
  const h = Math.max(1, Math.round(cssH));
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

/** A colour token from DESIGN.md, read from the element's computed style (no literals in components). */
export function token(el: Element, name: string): string {
  return getComputedStyle(el).getPropertyValue(name).trim();
}

/** Peak magnitude of a min/max peaks array, never 0 (so a silent trace draws flat, not NaN). */
export function peakScale(peaks: number[]): number {
  let m = 0;
  for (const p of peaks) m = Math.max(m, Math.abs(p));
  return m > 1e-6 ? m : 1;
}

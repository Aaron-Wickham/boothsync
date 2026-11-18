import type { WaveformResult } from "../api/types";

export type Bands = NonNullable<WaveformResult["bands"]>;

/** The bands of a peaks span when they line up with its buckets (one value per min/max pair), else null: draw the single colour. */
export function usableBands(span: { peaks: number[]; bands?: Bands } | null): Bands | null {
  const b = span?.bands;
  if (!span || !b) return null;
  const n = span.peaks.length / 2;
  return b.low.length === n && b.mid.length === n && b.high.length === n ? b : null;
}

/** The loudest stack (low + mid + high) of the span, never 0. */
export function bandScale(b: Bands): number {
  let m = 0;
  for (let i = 0; i < b.low.length; i++) m = Math.max(m, b.low[i] + b.mid[i] + b.high[i]);
  return m > 1e-6 ? m : 1;
}

/**
 * Half heights (px from the centre line) of bucket i's three stacked bars: low at the centre, mid
 * around it, high outermost. Each value is the outer edge of that band; the loudest stack fills `half`.
 */
export function bandHeights(b: Bands, i: number, half: number, scale = bandScale(b)): { low: number; mid: number; high: number } {
  const k = half / scale;
  const low = Math.max(0, b.low[i]) * k;
  const mid = low + Math.max(0, b.mid[i]) * k;
  const high = mid + Math.max(0, b.high[i]) * k;
  return { low, mid, high };
}

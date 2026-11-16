/** What the trace drawing needs of a span: the master time its points cover. */
export interface TraceSpan {
  masterStart: number;
  masterEnd: number;
}

/**
 * Left edge, in px, of point `i` of `n` in a trace. Both beat traces use it, so the master and
 * the camera share one convention (point k covers [start + k*span/n, ...), as the engine says) and
 * a nudge, which moves only the camera's masterStart/masterEnd, shifts only the camera.
 * `xScale` maps master time to px.
 */
export function traceX(span: TraceSpan, i: number, n: number, xScale: (t: number) => number): number {
  const x0 = xScale(span.masterStart);
  return x0 + (i * (xScale(span.masterEnd) - x0)) / n;
}

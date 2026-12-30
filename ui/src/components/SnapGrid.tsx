import { useMemo } from "react";
import type { Grid } from "../api/types";
import { snapLines } from "../lib/snap";
import type { View } from "../lib/timeline";

const path = (xs: number[]) => xs.map((x) => `M${Math.floor(x) + 0.5} 0V1`).join("");

/** The beats and bars a scrub lands on, through every row under the songs and sections (Snap is on). */
export default function SnapGrid({ grid, view, widthPx, dim, songRows }: { grid: Grid; view: View; widthPx: number; dim: boolean; songRows: boolean }) {
  const { start, end } = view;
  const { beats, bars } = useMemo(() => snapLines(grid, { start, end }, widthPx), [grid, start, end, widthPx]);
  if (!beats.length && !bars.length) return null;
  return (
    <svg className={`tl-snap-grid${songRows ? "" : " no-songs"}${dim ? " dim" : ""}`} data-testid="snap-grid" viewBox={`0 0 ${widthPx} 1`} preserveAspectRatio="none" aria-hidden="true">
      <path className="beat" d={path(beats)} />
      <path className={beats.length ? "bar" : "beat"} d={path(bars)} />
    </svg>
  );
}

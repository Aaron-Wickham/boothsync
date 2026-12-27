import { useRef } from "react";
import type { JobStats } from "../lib/jobs";

/**
 * Job stats for the eye: the overall percent never runs backwards while a batch is running (a job that joins
 * adds work: 23% → 6%; the figure waits where it was instead). A new batch starts from 0 again.
 */
export function useSteadyStats(stats: JobStats): JobStats {
  const high = useRef(0);
  if (stats.active === 0) high.current = 0;
  else high.current = Math.max(high.current, stats.pct);
  const pct = stats.active === 0 ? stats.pct : high.current;
  const last = useRef<{ from: JobStats; out: JobStats } | null>(null);
  if (last.current?.from === stats && last.current.out.pct === pct) return last.current.out;
  const out = pct === stats.pct ? stats : { ...stats, pct };
  last.current = { from: stats, out };
  return out;
}

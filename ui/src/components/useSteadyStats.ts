import { useRef } from "react";
import type { JobStats } from "../lib/jobs";

/**
 * The overall time left is only worth saying once every job in the batch has one: with jobs still waiting, or
 * running ones too new to time (8 proxies just started), the few that do have a figure would stand for all
 * of them ("~1 min").
 */
export function trustedEta(stats: JobStats): number | null {
  if (stats.etaMin == null || stats.groups.queued.length > 0) return null;
  return stats.groups.running.every((j) => stats.jobEta[j.id] != null) ? stats.etaMin : null;
}

/**
 * Job stats for the eye: the overall percent never runs backwards while a batch is running (a job that joins
 * drops the average: 23% → 6%; the figure waits where it was instead), and the overall ETA shows only once it
 * can be trusted. A new batch starts from 0 again.
 */
export function useSteadyStats(stats: JobStats): JobStats {
  const high = useRef(0);
  if (stats.active === 0) high.current = 0;
  else high.current = Math.max(high.current, stats.pct);
  const pct = stats.active === 0 ? stats.pct : high.current;
  const etaMin = trustedEta(stats);
  const last = useRef<{ from: JobStats; out: JobStats } | null>(null);
  if (last.current?.from === stats && last.current.out.pct === pct && last.current.out.etaMin === etaMin) return last.current.out;
  const out = pct === stats.pct && etaMin === stats.etaMin ? stats : { ...stats, pct, etaMin };
  last.current = { from: stats, out };
  return out;
}

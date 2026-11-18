import { useLocation } from "react-router-dom";

/** The steps that live on the one Timeline screen, each its own route under /p/:id/. */
export const TIMELINE_STEPS = ["drops", "cuts", "motion", "export", "clips"] as const;
export type TimelineStep = (typeof TIMELINE_STEPS)[number];

export const STEP_NAMES: Record<TimelineStep, string> = { drops: "Drops", cuts: "Cuts", motion: "Motion", export: "Export", clips: "Clips" };

const isStep = (v: string | null | undefined): v is TimelineStep => (TIMELINE_STEPS as readonly string[]).includes(v ?? "");

/** The Timeline step of a /p/:id/<step> path, null on any other path. */
export function stepOfPath(pathname: string): TimelineStep | null {
  const m = /^\/p\/[^/]+\/([^/]+)\/?$/.exec(pathname);
  return m && isStep(m[1]) ? m[1] : null;
}

/** The step an old `/timeline?step=` link names, null when it names none. */
export function stepOfSearch(search: string): TimelineStep | null {
  const v = new URLSearchParams(search).get("step");
  return isStep(v) ? v : null;
}

/** The step of the current route (Drops off the four step routes). */
export function useTimelineStep(): TimelineStep {
  return stepOfPath(useLocation().pathname) ?? "drops";
}

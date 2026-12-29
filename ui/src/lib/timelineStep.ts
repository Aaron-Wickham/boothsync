import { useLocation } from "react-router-dom";

/** The steps that live on the one Timeline screen, each its own route under /p/:id/. */
export const TIMELINE_STEPS = ["drops", "cuts", "motion", "colour", "export", "clips"] as const;
export type TimelineStep = (typeof TIMELINE_STEPS)[number];

export const STEP_NAMES: Record<TimelineStep, string> = { drops: "Drops", cuts: "Cuts", motion: "Motion", colour: "Color", export: "Export", clips: "Clips" };

const isStep = (v: string | null | undefined): v is TimelineStep => (TIMELINE_STEPS as readonly string[]).includes(v ?? "");

/** The Timeline step of a /p/:id/<step> path (or /p/:id/clips/:clipId, one clip open), null on any other path. */
export function stepOfPath(pathname: string): TimelineStep | null {
  if (clipOfPath(pathname) !== null) return "clips";
  const m = /^\/p\/[^/]+\/([^/]+)\/?$/.exec(pathname);
  return m && isStep(m[1]) ? m[1] : null;
}

/** The open clip's id on /p/:id/clips/:clipId, null on any other path. */
export function clipOfPath(pathname: string): string | null {
  const m = /^\/p\/[^/]+\/clips\/([^/]+)\/?$/.exec(pathname);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1]; // a stray "%" is no code: as typed (no clip has it, so the screen says the clip is gone)
  }
}

/** The step an old `/timeline?step=` link names, null when it names none. */
export function stepOfSearch(search: string): TimelineStep | null {
  const v = new URLSearchParams(search).get("step");
  return isStep(v) ? v : null;
}

/** The step of the current route (Drops off the step routes). */
export function useTimelineStep(): TimelineStep {
  return stepOfPath(useLocation().pathname) ?? "drops";
}

/** The clip open on the Clips step (/p/:id/clips/:clipId), null on the list and every other route. */
export function useOpenClipId(): string | null {
  return clipOfPath(useLocation().pathname);
}

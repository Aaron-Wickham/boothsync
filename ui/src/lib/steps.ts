import type { Job, Project } from "../api/types";
import type { TrailStep } from "../ui/StepTrail";
import { attentionCount } from "./attention";
import { readiness, usableRecordings } from "./readiness";

/** The steps that live on the Timeline screen, chosen by `?step=`. */
export const TIMELINE_STEPS = ["drops", "cuts", "motion", "clips"] as const;
export type TimelineStep = (typeof TIMELINE_STEPS)[number];

const STEPS = [
  { id: "import", label: "Import", path: "import" },
  { id: "sync", label: "Sync", path: "sync" },
  { id: "drops", label: "Drops", path: "timeline?step=drops" },
  { id: "cuts", label: "Cuts", path: "timeline?step=cuts" },
  { id: "motion", label: "Motion", path: "timeline?step=motion" },
  { id: "clips", label: "Clips", path: "timeline?step=clips" },
] as const;

/** Each step's path under /p/:id/, in order: ⌥1–6 go to them. */
export const STEP_PATHS: string[] = STEPS.map((s) => s.path);

/** The Timeline step named by a `?step=` query, or null when it names none. */
export function timelineStep(search: string): TimelineStep | null {
  const v = new URLSearchParams(search).get("step");
  return (TIMELINE_STEPS as readonly string[]).includes(v ?? "") ? (v as TimelineStep) : null;
}

function currentStep(projectId: string, pathname: string, search: string): string | null {
  const base = `/p/${projectId}/`;
  if (!pathname.startsWith(base)) return null;
  const slug = pathname.slice(base.length).split("/")[0];
  if (slug === "import" || slug === "sync") return slug;
  if (slug === "timeline") return timelineStep(search) ?? "drops";
  return null;
}

/**
 * The six-step bar. Import is done when Continue would be enabled, Sync when every usable (online,
 * not failed) recording is synced and nothing needs the user; Drops, Cuts, Motion and Clips never show done (the shell does
 * not load the analysis or the edit). The step you are on is current, done or not.
 */
export function projectSteps(projectId: string, project: Project, jobs: Job[], pathname: string, search: string): TrailStep[] {
  const current = currentStep(projectId, pathname, search);
  const attention = attentionCount(project, jobs);
  // Sync is done over the recordings Import counts: an offline or failed one is skipped, not waited on.
  const usable = usableRecordings(project, jobs);
  const synced = usable.length > 0 && usable.every((r) => ["ok", "manual"].includes(project.sync[r.id]?.status ?? "pending"));
  const done: Record<string, boolean> = {
    import: readiness(project, jobs).ready,
    sync: attention === 0 && synced,
  };
  return STEPS.map((s) => {
    const step: TrailStep = {
      id: s.id,
      label: s.label,
      href: `/p/${projectId}/${s.path}`,
      state: s.id === current ? "current" : done[s.id] ? "done" : "next",
    };
    if (s.id === "sync" && attention > 0) {
      step.name = `Sync, ${attention} ${attention === 1 ? "needs" : "need"} attention`;
      step.badge = { text: String(attention), tone: "review" };
    }
    return step;
  });
}

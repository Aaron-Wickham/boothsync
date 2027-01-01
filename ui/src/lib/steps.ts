import type { Job, Project } from "../api/types";
import type { TrailStep } from "../ui/StepTrail";
import { attentionCount } from "./attention";
import { readiness, usableRecordings } from "./readiness";
import type { TimelineStatus } from "./timelineStatus";
import { stepOfPath } from "./timelineStep";

const STEPS = [
  { id: "import", label: "Import", path: "import" },
  { id: "sync", label: "Sync", path: "sync" },
  { id: "drops", label: "Drops", path: "drops" },
  { id: "cuts", label: "Cuts", path: "cuts" },
  { id: "motion", label: "Motion", path: "motion" },
  { id: "colour", label: "Color", path: "colour" },
  { id: "clips", label: "Clips", path: "clips" },
  { id: "export", label: "Export", path: "export" },
] as const;

/** An event is split into sets, and each set has the steps above in a project of its own. */
const EVENT_STEPS = [STEPS[0], STEPS[1], { id: "sets", label: "Sets", path: "sets" }] as const;

const stepsOf = (event: boolean) => (event ? EVENT_STEPS : STEPS);

/** Each step's path under /p/:id/, in order: ⌥1–8 go to them. */
export const STEP_PATHS: string[] = STEPS.map((s) => s.path);

/** The same for an event. */
export const EVENT_STEP_PATHS: string[] = EVENT_STEPS.map((s) => s.path);

/** Each step's name on screen, by its id. */
export const STEP_LABEL: Record<string, string> = Object.fromEntries([...STEPS, EVENT_STEPS[2]].map((s) => [s.id, s.label]));

/** The name of the step an address (/p/:id/…) is on. */
export function stepLabel(pathname: string): string | undefined {
  return STEP_LABEL[pathname.split("/")[3]];
}

function currentStep(projectId: string, pathname: string): string | null {
  const base = `/p/${projectId}/`;
  if (!pathname.startsWith(base)) return null;
  const slug = pathname.slice(base.length).split("/")[0];
  if (slug === "import" || slug === "sync" || slug === "sets") return slug;
  return stepOfPath(pathname);
}

/**
 * The eight-step bar, or an event's three steps (Sets is done once every set has its project). Import is done when Continue would be enabled, Sync when every usable (online,
 * not failed) recording is synced and nothing needs the user. The engine says the rest (`useEngineSteps`) until the Timeline,
 * once loaded, reports it live (`status`): Drops is done when nothing needs a check and carries the to-check count, Cuts, Motion and Colour once an edit exists, Export once the
 * video is saved (or a Premiere project written) and still matches the edit, Clips once every clip is exported since it last changed. The step you are on is current and keeps its check when it is done.
 */
export function projectSteps(projectId: string, project: Project, jobs: Job[], pathname: string, status: TimelineStatus = {}): TrailStep[] {
  const current = currentStep(projectId, pathname);
  const attention = attentionCount(project, jobs);
  // Sync is done over the recordings Import counts: an offline or failed one is skipped, not waited on.
  const usable = usableRecordings(project, jobs);
  const synced = usable.length > 0 && usable.every((r) => ["ok", "manual"].includes(project.sync[r.id]?.status ?? "pending"));
  const done: Record<string, boolean> = {
    import: readiness(project, jobs).ready,
    sync: attention === 0 && synced,
    drops: !!status.dropsProgress?.done,
    cuts: !!status.hasEdit,
    motion: !!status.hasEdit,
    colour: !!status.hasEdit,
    export: !!status.exportDone,
    clips: !!status.clipsDone,
    sets: !!project.event?.sets.length && project.event.sets.every((s) => s.project_id),
  };
  const todo = status.dropsProgress?.todo ?? 0;
  return stepsOf(!!project.event).map((s) => {
    const step: TrailStep = {
      id: s.id,
      label: s.label,
      href: `/p/${projectId}/${s.path}`,
      state: s.id === current ? "current" : done[s.id] ? "done" : "next",
      ...(s.id === current && done[s.id] ? { done: true } : {}),
    };
    if (s.id === "sync" && attention > 0) {
      step.name = `Sync, ${attention} ${attention === 1 ? "needs" : "need"} attention`;
      step.badge = { text: String(attention), tone: "review" };
    }
    if (s.id === "drops" && todo > 0) {
      step.name = `Drops, ${todo} to check`;
      step.badge = { text: String(todo), tone: "review" };
    }
    return step;
  });
}

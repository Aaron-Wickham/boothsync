/** The way on from Import: Sync, or Drops (Sets for an event) when Sync has nothing to check. The same on every page of the step. */
import type { Job, Project } from "../api/types";
import { failedSyncTargets } from "./attention";
import { nextStep } from "./readiness";
import { placedByClock } from "./reasons";
import { soundRows } from "./roomSound";

export function importNext(project: Project, jobs: Job[]): { name: "Drops" | "Sets" | "Sync"; path: "drops" | "sets" | "sync"; ready: boolean; reason: string | null } {
  const step = nextStep(project, jobs, null);
  // Sync is a check: with every recording matched by sound and nothing to look at, the way on is the step after it (Sync stays in the steps)
  const failed = failedSyncTargets(jobs);
  const settled = soundRows(project)
    .flatMap((c) => c.recordings)
    .every((x) => {
      const s = project.sync[x.id];
      return !x.offline && !failed.has(x.id) && (s?.status === "ok" || s?.status === "manual") && !(placedByClock(s) && (s.decision_rev ?? 0) === 0);
    });
  const after = project.event ? ({ name: "Sets", path: "sets" } as const) : ({ name: "Drops", path: "drops" } as const);
  const ready = step.action === "continue" && step.enabled;
  return {
    name: ready && settled ? after.name : "Sync",
    path: settled ? after.path : "sync",
    ready,
    reason: (step.action === "continue" ? step.reason : step.action === "master" ? "Add the music first" : step.action === "camera" ? "Add a camera first" : step.title) ?? null,
  };
}

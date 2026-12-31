/** The way on from Import: Sync, or Drops when Sync has nothing to check. The same on every page of the step. */
import type { Job, Project } from "../api/types";
import { failedSyncTargets } from "./attention";
import { nextStep } from "./readiness";
import { placedByClock } from "./reasons";
import { soundRows } from "./roomSound";

export function importNext(project: Project, jobs: Job[]): { name: "Drops" | "Sync"; path: "drops" | "sync"; ready: boolean; reason: string | null } {
  const step = nextStep(project, jobs, null);
  // Sync is a check: with every recording matched by sound and nothing to look at, the way on is Drops (Sync stays in the steps)
  const failed = failedSyncTargets(jobs);
  const settled = soundRows(project)
    .flatMap((c) => c.recordings)
    .every((x) => {
      const s = project.sync[x.id];
      return !x.offline && !failed.has(x.id) && (s?.status === "ok" || s?.status === "manual") && !(placedByClock(s) && (s.decision_rev ?? 0) === 0);
    });
  const ready = step.action === "continue" && step.enabled;
  return {
    name: ready && settled ? "Drops" : "Sync",
    path: settled ? "drops" : "sync",
    ready,
    reason: (step.action === "continue" ? step.reason : step.action === "master" ? "Add the music first" : step.action === "camera" ? "Add a camera first" : step.title) ?? null,
  };
}

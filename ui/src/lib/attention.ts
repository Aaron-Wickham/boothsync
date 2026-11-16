import type { Job, Project } from "../api/types";
import { needsAttention } from "./status";

function failedSyncTargets(jobs: Job[]): Set<string> {
  return new Set(jobs.filter((j) => j.kind === "sync" && j.status === "failed" && j.target).map((j) => j.target as string));
}

/** Recordings whose sync needs the user: needs review, needs an offset, or its sync job failed. */
export function attentionCount(project: Project, jobs: Job[]): number {
  const failed = failedSyncTargets(jobs);
  let n = 0;
  for (const cam of project.cameras)
    for (const r of cam.recordings) if (needsAttention(project.sync[r.id], failed.has(r.id))) n++;
  return n;
}

/** True when there is at least one recording and every one is synced (ok) or set by hand. */
export function allSynced(project: Project): boolean {
  const recs = project.cameras.flatMap((c) => c.recordings);
  return recs.length > 0 && recs.every((r) => ["ok", "manual"].includes(project.sync[r.id]?.status ?? "pending"));
}

import type { Job, Project } from "../api/types";
import { needsAttention } from "./status";
import { soundRows } from "./roomSound";

/**
 * Recordings whose latest sync job failed. A retry adds a new job and leaves the old failed one in
 * the list, so only the newest sync job per recording counts (jobs arrive oldest first).
 */
export function failedSyncTargets(jobs: Job[]): Set<string> {
  const latest = new Map<string, Job["status"]>();
  for (const j of jobs) if (j.kind === "sync" && j.target) latest.set(j.target, j.status);
  return new Set([...latest].filter(([, status]) => status === "failed").map(([target]) => target));
}

/** Recordings whose sync needs the user: needs review, needs an offset, or its latest sync job failed. */
export function attentionCount(project: Project, jobs: Job[]): number {
  const failed = failedSyncTargets(jobs);
  let n = 0;
  for (const cam of soundRows(project))
    for (const r of cam.recordings) if (needsAttention(project.sync[r.id], failed.has(r.id))) n++;
  return n;
}

/** True when there is at least one recording and every one is synced (ok) or set by hand. */
export function allSynced(project: Project): boolean {
  const recs = soundRows(project).flatMap((c) => c.recordings);
  return recs.length > 0 && recs.every((r) => ["ok", "manual"].includes(project.sync[r.id]?.status ?? "pending"));
}

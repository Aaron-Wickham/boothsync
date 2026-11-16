import type { Job, Project } from "../api/types";
import { groupJobs } from "./jobs";

export interface Readiness {
  proxyDone: number;
  proxyTotal: number;
  syncDone: number;
  syncTotal: number;
  /** offline recordings without a proxy: left out of the counts */
  skipped: number;
  failed: number;
  ready: boolean;
  /** Why Continue is disabled (plus any skipped note); empty when nothing needs saying. */
  reason: string;
  /** rule 4: the reason points at the jobs list */
  reasonOpensJobs: boolean;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Readiness is derived from data only; it never has a loading state. */
export function readiness(project: Project, jobs: Job[]): Readiness {
  const recs = project.cameras.flatMap((c) => c.recordings);
  const skipped = recs.filter((r) => r.offline && !r.proxy_path).length;
  const active = recs.filter((r) => !r.offline);
  const failedJobs = groupJobs(jobs).failed;
  const failedFor = (kind: string, id: string) => failedJobs.some((j) => j.kind === kind && j.target === id);
  const hasSync = (id: string) => (project.sync[id]?.status ?? "pending") !== "pending";

  const needProxy = active.filter((r) => !r.proxy_path);
  const needSync = active.filter((r) => !hasSync(r.id));
  const proxyDone = active.length - needProxy.length;
  const syncDone = active.length - needSync.length;
  const ready = project.master_audio !== null && recs.length > 0 && needProxy.length === 0 && needSync.length === 0;

  const waitingProxy = needProxy.filter((r) => !failedFor("proxy", r.id)).length;
  const waitingSync = needSync.filter((r) => !failedFor("sync", r.id) && !failedFor("proxy", r.id)).length;
  let base = "";
  let reasonOpensJobs = false;
  if (!project.master_audio) base = "Set the master audio to start syncing";
  else if (recs.length === 0) base = "Add a camera and its footage";
  else if (!ready) {
    if (waitingProxy + waitingSync > 0) {
      const bits = [];
      if (waitingProxy) bits.push(n(waitingProxy, "proxy", "proxies"));
      if (waitingSync) bits.push(n(waitingSync, "sync", "syncs"));
      base = `Waiting on ${bits.join(" and ")}`;
    } else {
      base = `${failedJobs.length} failed. See the jobs list`;
      reasonOpensJobs = true;
    }
  }
  const note = skipped > 0 ? `${n(skipped, "offline recording", "offline recordings")} skipped` : "";
  return {
    proxyDone, proxyTotal: active.length, syncDone, syncTotal: active.length, skipped,
    failed: failedJobs.length, ready, reason: [base, note].filter(Boolean).join(" · "), reasonOpensJobs,
  };
}

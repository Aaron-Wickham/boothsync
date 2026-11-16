import type { Job, Project } from "../api/types";
import { groupJobs } from "./jobs";

export interface ReadinessReason {
  /** Why Continue is disabled; empty when nothing needs saying. */
  text: string;
  /** "jobs": the text is followed by a "See the jobs list" action. */
  action: "jobs" | null;
  /** Extra fact shown after the text, e.g. "1 offline recording skipped". */
  note: string;
}

export interface Readiness {
  proxyDone: number;
  proxyTotal: number;
  /** recordings synced ok or set by hand */
  syncDone: number;
  syncTotal: number;
  /** recordings with a result that still needs the user */
  needsReview: number;
  needsOffset: number;
  /** offline recordings without a proxy: left out of the counts */
  skipped: number;
  failed: number;
  ready: boolean;
  reason: ReadinessReason;
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Readiness is derived from data only; it never has a loading state. */
export function readiness(project: Project, jobs: Job[]): Readiness {
  const recs = project.cameras.flatMap((c) => c.recordings);
  const skipped = recs.filter((r) => r.offline && !r.proxy_path).length;
  const active = recs.filter((r) => !r.offline);
  const failedJobs = groupJobs(jobs).failed;
  const failedFor = (kind: string, id: string) => failedJobs.some((j) => j.kind === kind && j.target === id);
  const status = (id: string) => project.sync[id]?.status ?? "pending";

  const needProxy = active.filter((r) => !r.proxy_path);
  const needSync = active.filter((r) => status(r.id) === "pending");
  const ready = project.master_audio !== null && active.length > 0 && needProxy.length === 0 && needSync.length === 0;

  const waitingProxy = needProxy.filter((r) => !failedFor("proxy", r.id));
  const waitingSync = needSync.filter((r) => !failedFor("sync", r.id) && !failedFor("proxy", r.id));
  const live = new Set(jobs.filter((j) => j.status === "queued" || j.status === "running").map((j) => j.target));
  /** waiting on something that has no queued or running job: it will not move by itself */
  const stuck = new Set([...waitingProxy, ...waitingSync].filter((r) => !live.has(r.id)).map((r) => r.id));

  const none: ReadinessReason = { text: "", action: null, note: "" };
  let reason = none;
  if (!project.master_audio) reason = { ...none, text: "Set the master audio to start syncing" };
  else if (recs.length === 0) reason = { ...none, text: "Add a camera and its footage" };
  else if (active.length === 0) reason = { ...none, text: "All recordings are offline. Connect the drive." };
  else if (!ready) {
    const bits = [];
    if (waitingProxy.length) bits.push(n(waitingProxy.length, "proxy", "proxies"));
    if (waitingSync.length) bits.push(n(waitingSync.length, "sync", "syncs"));
    if (bits.length && stuck.size === 0) reason = { ...none, text: `Waiting on ${bits.join(" and ")}` };
    else if (failedJobs.length > 0) reason = { ...none, text: `${failedJobs.length} failed`, action: "jobs" };
    else reason = { ...none, text: `Nothing is running for ${n(stuck.size, "recording", "recordings")}. Re-add the files or check the jobs list` };
  }
  const note = skipped > 0 ? `${n(skipped, "offline recording", "offline recordings")} skipped` : "";
  return {
    proxyDone: active.length - needProxy.length,
    proxyTotal: active.length,
    syncDone: active.filter((r) => ["ok", "manual"].includes(status(r.id))).length,
    syncTotal: active.length,
    needsReview: active.filter((r) => status(r.id) === "needs_review").length,
    needsOffset: active.filter((r) => status(r.id) === "manual_required").length,
    skipped,
    failed: failedJobs.length,
    ready,
    reason: { ...reason, note },
  };
}

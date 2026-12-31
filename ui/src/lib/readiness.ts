import type { Job, Project, Recording } from "../api/types";
import { playsOriginal } from "./originalPlayer";
import { groupJobs, jobsForProject, latestJob } from "./jobs";
import { minutesText } from "./timeLeft";
import { musicGone, recGone } from "./missing";
import { soundRows } from "./roomSound";
import { realCameras } from "./sphere";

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
  /** online recordings whose latest proxy or sync job failed: skipped, like offline ones */
  failedSkipped: number;
  /** waiting on something with no queued or running job: it will not move by itself */
  stuckIds: string[];
  /** recordings with something to listen to: syncDone + needsReview + needsOffset */
  reviewable: number;
  ready: boolean;
  reason: ReadinessReason;
}

/** A recording is failed when its latest proxy job or latest sync job failed; a newer queued, running or done job clears it. */
export function isFailedRecording(rec: { id: string }, jobs: Job[]): boolean {
  return latestJob(jobs, "proxy", rec.id)?.status === "failed" || latestJob(jobs, "sync", rec.id)?.status === "failed";
}

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Jobs that move a recording towards Continue; analyze does not. */
const PIPELINE: ReadonlySet<Job["kind"]> = new Set(["import", "proxy", "sync", "place", "video"]);

/** Online recordings that have not failed: the set Continue and Sync ✓ wait on. */
export function usableRecordings(project: Project, jobs: Job[]) {
  return soundRows(project).flatMap((c) => c.recordings).filter((r) => !r.offline && !isFailedRecording(r, jobs));
}

const GONE = "All recordings were moved or deleted.";
/** every file is gone from a drive that is there: connecting one won't help */
const allGone = (recs: Recording[]) => recs.every(recGone);

/** Readiness is derived from data only; it never has a loading state. */
export function readiness(project: Project, allJobs: Job[]): Readiness {
  const jobs = jobsForProject(allJobs, project);
  const recs = soundRows(project).flatMap((c) => c.recordings);
  /** a camera's own: room sound alone makes no set */
  const filmed = new Set(realCameras(project).flatMap((c) => c.recordings.map((r) => r.id)));
  const skipped = recs.filter((r) => r.offline && !r.proxy_path).length;
  const active = recs.filter((r) => !r.offline);
  const failedJobs = groupJobs(jobs).failed;
  const failedRecs = active.filter((r) => isFailedRecording(r, jobs));
  const usable = active.filter((r) => !isFailedRecording(r, jobs));
  const status = (id: string) => project.sync[id]?.status ?? "pending";

  const waitingProxy = usable.filter((r) => !r.proxy_path);
  const waitingSync = usable.filter((r) => status(r.id) === "pending");
  // footage that plays from its own files holds nobody up: its preview is made meanwhile
  const unwatchable = waitingProxy.filter((r) => !filmed.has(r.id) || !playsOriginal(r));
  const ready = project.master_audio !== null && usable.some((r) => filmed.has(r.id)) && unwatchable.length === 0 && waitingSync.length === 0;
  // A batch queues its syncs only once every proxy in it is done, so a recording waiting on a sync
  // has no job of its own while others still build. Stuck means nothing in the pipeline is live.
  const pipelineLive = jobs.some((j) => PIPELINE.has(j.kind) && (j.status === "queued" || j.status === "running"));
  /** waiting on something while no import, proxy, sync, clock-check or footage-check job is live */
  const stuck = new Set(pipelineLive ? [] : [...waitingProxy, ...waitingSync].map((r) => r.id));

  const none: ReadinessReason = { text: "", action: null, note: "" };
  let reason = none;
  if (!project.master_audio) reason = { ...none, text: "Add the music to start syncing" };
  else if (filmed.size === 0) reason = { ...none, text: "Add a camera and its footage" };
  else if (!active.some((r) => filmed.has(r.id))) reason = { ...none, text: allGone(recs.filter((r) => filmed.has(r.id))) ? GONE : "All recordings are offline. Connect the drive." };
  else if (!usable.some((r) => filmed.has(r.id))) reason = { ...none, text: "Every recording failed", action: "jobs" };
  else if (!ready) {
    const bits = [];
    if (unwatchable.length) bits.push(n(unwatchable.length, "preview", "previews"));
    if (waitingSync.length) bits.push(n(waitingSync.length, "sync", "syncs"));
    if (bits.length && stuck.size === 0) reason = { ...none, text: `Waiting on ${bits.join(" and ")}` };
    else if (failedRecs.length > 0) reason = { ...none, text: `${failedRecs.length} failed`, action: "jobs" };
    else reason = { ...none, text: `Nothing is running for ${n(stuck.size, "recording", "recordings")}. Re-add the files or check the jobs list` };
  }
  const notes = [];
  if (skipped > 0) notes.push(`${n(skipped, "offline recording", "offline recordings")} skipped`);
  // when every recording failed the reason already says so
  if (failedRecs.length > 0 && usable.length > 0) notes.push(`${n(failedRecs.length, "failed recording", "failed recordings")} skipped`);
  const note = notes.join(", ");
  const syncDone = usable.filter((r) => ["ok", "manual"].includes(status(r.id))).length;
  const needsReview = usable.filter((r) => status(r.id) === "needs_review").length;
  const needsOffset = usable.filter((r) => status(r.id) === "manual_required").length;
  return {
    proxyDone: usable.length - waitingProxy.length,
    proxyTotal: usable.length,
    syncDone,
    syncTotal: usable.length,
    needsReview,
    needsOffset,
    skipped,
    failed: failedJobs.length,
    failedSkipped: failedRecs.length,
    stuckIds: [...stuck],
    reviewable: syncDone + needsReview + needsOffset,
    ready,
    reason: { ...reason, note },
  };
}

export type NextAction = "master" | "camera" | "restart" | "continue";
export type Secondary = { kind: "review"; count: number } | { kind: "jobs" } | null;
export interface NextStep {
  title: string;
  body: string;
  action: NextAction;
  secondary: Secondary;
  enabled: boolean;
  reason: string;
}

/** The one thing Import should offer next. Precedence: master, recordings, offline, all failed, master offline, stuck, waiting, ready. */
export function nextStep(project: Project, allJobs: Job[], etaMin: number | null): NextStep {
  const jobs = jobsForProject(allJobs, project);
  const r = readiness(project, jobs);
  const filmed = realCameras(project).flatMap((c) => c.recordings);
  const online = soundRows(project).flatMap((c) => c.recordings).filter((x) => !x.offline);
  const filmedOnline = filmed.filter((x) => !x.offline);
  const base = { secondary: null, enabled: true, reason: "" } as const;

  if (!project.master_audio) {
    return {
      ...base, action: "master", reason: r.reason.text, title: "Add your music",
      body: "The full-set recording from the mixer or XDJ: WAV, AIFF, FLAC or MP3. Every camera syncs to it.",
    };
  }
  if (filmed.length === 0) {
    return { ...base, action: "camera", title: "Add a camera's footage", body: "One per camera you filmed with. Then add its files or its folder." };
  }
  if (filmedOnline.length === 0) {
    return allGone(filmed)
      ? { ...base, action: "continue", enabled: false, reason: r.reason.text, title: "Locate your footage", body: GONE }
      : { ...base, action: "continue", enabled: false, reason: r.reason.text, title: "Connect your footage drive", body: "All recordings are offline." };
  }
  if (filmedOnline.every((x) => isFailedRecording(x, jobs))) {
    return {
      ...base, action: "continue", enabled: false, secondary: { kind: "jobs" }, reason: "Every recording failed",
      title: "Every recording failed", body: "Try them again from the jobs list, or remove them.",
    };
  }
  if (project.master_offline && !r.ready) {
    const gone = musicGone(project);
    return {
      ...base, action: "continue", enabled: false, reason: gone ? "The music was moved or deleted" : "The music is offline",
      title: gone ? "Locate your music" : "Connect the drive with your music", body: "Syncing waits until BoothSync can read the music.",
    };
  }
  if (r.stuckIds.length > 0) {
    const k = r.stuckIds.length;
    return {
      ...base, action: "restart", secondary: { kind: "jobs" },
      title: `${k} ${k === 1 ? "recording isn't" : "recordings aren't"} being processed`,
      body: "Nothing is running for them, so they won't move on their own.",
    };
  }
  if (!r.ready) {
    const status = (id: string) => project.sync[id]?.status ?? "pending";
    const watchable = (x: Recording) => filmed.includes(x) && playsOriginal(x);
    // the time left counts the previews being made, which nobody is waiting on once the footage plays
    const eta = online.some((x) => !x.proxy_path && watchable(x)) ? null : etaMin;
    const togo = online.filter((x) => !isFailedRecording(x, jobs) && ((!x.proxy_path && !watchable(x)) || status(x.id) === "pending")).length;
    // one short fact that fits the header: what is running now, and the time until all of it is done
    const doing = online.some((x) => !isFailedRecording(x, jobs) && !x.proxy_path && !watchable(x)) ? "Making previews" : "Syncing";
    return {
      ...base, action: "continue", enabled: false, reason: r.reason.text,
      secondary: r.reviewable > 0 ? { kind: "review", count: r.reviewable } : null,
      title: eta === null ? doing : `${doing} · ${minutesText(eta)} left`,
      body:
        `${n(togo, "recording", "recordings")} to go.` +
        (r.reviewable > 0 ? ` You can start listening to the ${r.reviewable} that are done.` : ""),
    };
  }
  if (r.failedSkipped > 0) {
    const k = r.failedSkipped;
    return {
      ...base, action: "continue", secondary: { kind: "jobs" }, title: "Ready: continue to Sync",
      body: k === 1
        ? "1 failed recording will be skipped. Try it again or remove it, below."
        : `${k} failed recordings will be skipped. Try them again or remove them, below.`,
    };
  }
  if (r.proxyDone < r.proxyTotal)
    return { ...base, action: "continue", title: "Ready: continue to Sync", body: "Previews are still being made. Until then your original files play." };
  return { ...base, action: "continue", title: "Ready: continue to Sync", body: "Every recording has a preview and a sync. Next, listen to anything that needs it." };
}

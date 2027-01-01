import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { Job, JobKind, Project } from "../api/types";
import { recordingLabel, stemText } from "./recordingLabel";
import { allRows, soundRows } from "./roomSound";
import { batchTime, jobLeft, RECENT_S, steadyEnd, wholeMinutes, type Sample } from "./timeLeft";

export const KIND_LABEL: Record<JobKind, string> = { import: "Import", proxy: "Preview", sync: "Sync", probe: "File check", place: "Clock check", analyze: "Music analysis", video: "Footage check", people: "Find people", follow: "Find the DJ", tracks: "Find tracks", render: "Save the video", history: "DJ history", library: "Music folder", lookup: "Song lookup", split: "Make a set", join: "Join the music", light: "Room light" };

/**
 * The jobs after a fresh read of the list. The engine keeps its jobs only while it runs, so one that was under way
 * before the read and isn't in the list was lost to a restart: it stays, as failed, rather than vanish without a word.
 */
export function keepLostJobs(before: Job[], fresh: Job[]): Job[] {
  const ids = new Set(fresh.map((j) => j.id));
  const lost = before
    .filter((j) => !ids.has(j.id) && (isActive(j) || j.error_code === "restarted"))
    // a video in the queue wasn't lost: it is in the list, waiting for Continue
    .map((j): Job => (j.export ? { ...j, status: "cancelled", error: null } : j))
    .map((j): Job => j.export ? j : (j.error_code === "restarted" ? j : { ...j, status: "failed", error: null, error_code: "restarted", retryable: j.kind === "proxy" || j.kind === "sync" }));
  return lost.length ? [...lost, ...fresh] : fresh;
}

/** Run a failed or cancelled job again. One lost to a restart has no id to retry: its recording is asked for whatever it is missing. */
export async function runAgain(job: Job): Promise<Job[]> {
  if (job.error_code !== "restarted" || !job.target) return [await api.retryJob(job.id)];
  const started = await api.processRecording(job.project_id, job.target);
  if (!started.some((j) => j.kind === job.kind)) dismissJob(job.id); // it isn't missing any more
  return started;
}

const isActive = (j: Job) => j.status === "queued" || j.status === "running";

/**
 * Everything about the jobs but how far along they are: the same string for as long as no job is
 * added, removed or changes state. What only asks "is it running / did it fail" (the lanes, the gate,
 * the step bar) keys on this, so a progress tick redoes none of it (audit U2).
 */
export function jobStatusKey(jobs: Job[]): string {
  let key = "";
  for (const j of jobs) key += `${j.id}\u0001${j.kind}\u0001${j.target ?? ""}\u0001${j.status}\u0001${j.error ?? ""}\u0002`;
  return key;
}

/** Whole percent of something still running: 100 is only for what is done. */
export const runningPct = (progress: number): number => Math.min(99, Math.round(Math.max(0, progress) * 100));

/** Mean progress (0-100) of queued and running jobs: the batch's percent until its time is known. */
export function overallPct(jobs: Job[]): number {
  const active = jobs.filter(isActive);
  if (!active.length) return 0;
  const mean = active.reduce((s, j) => s + Math.min(1, Math.max(0, j.progress)), 0) / active.length;
  return runningPct(mean);
}

const BY_RECORDING: ReadonlySet<JobKind> = new Set(["proxy", "sync", "video"]);
const BY_CAMERA: ReadonlySet<JobKind> = new Set(["import", "place"]);

/**
 * The jobs that still belong to the project: proxy, sync and footage-check jobs whose recording is
 * gone, and import and clock-check jobs whose camera is gone, are dropped. A removed recording's
 * failed job would otherwise read "1 failed" for good.
 */
export function jobsForProject(jobs: Job[], project: Project | null): Job[] {
  if (!project) return jobs;
  const cams = new Set(project.cameras.map((c) => c.id));
  const recs = new Set(allRows(project).flatMap((c) => c.recordings.map((r) => r.id)));
  const kept = jobs.filter((j) => {
    if (BY_RECORDING.has(j.kind)) return j.target != null && recs.has(j.target);
    if (BY_CAMERA.has(j.kind)) return j.target != null && cams.has(j.target);
    return true;
  });
  return kept.length === jobs.length ? jobs : kept;
}

export interface JobGroups {
  running: Job[];
  queued: Job[];
  /** latest job of its kind and target is failed */
  failed: Job[];
  /** latest job of its kind and target was cancelled */
  cancelled: Job[];
  /** last 5 only */
  done: Job[];
  doneCount: number;
}

/** Jobs that are the newest of their kind and target. A retry leaves the old failed job behind; it is stale. */
function latestPerTarget(jobs: Job[]): Job[] {
  const latest = new Map<string, Job>();
  jobs.forEach((j, i) => latest.set(`${j.kind}|${j.target ?? `#${i}`}`, j));
  return [...latest.values()];
}

export function groupJobs(jobs: Job[], dismissed: ReadonlySet<string> = NO_DISMISSED): JobGroups {
  const done = jobs.filter((j) => j.status === "done");
  // a failed or cancelled job the user dismissed stops counting (it stays dismissed on this Mac)
  const current = latestPerTarget(jobs).filter((j) => !dismissed.has(j.id));
  return {
    running: jobs.filter((j) => j.status === "running"),
    queued: jobs.filter((j) => j.status === "queued"),
    failed: current.filter((j) => j.status === "failed"),
    cancelled: current.filter((j) => j.status === "cancelled"),
    done: done.slice(-5),
    doneCount: done.length,
  };
}

/** "{Kind} · {camera label} · {recording label}". Proxy and sync jobs target a recording; import and place target a camera. */
export function jobTitle(job: Job, project: Project | null): string {
  const parts: string[] = [KIND_LABEL[job.kind]];
  if (job.kind === "render") parts.push(job.target === "full_set" ? "Full set" : job.target === "audio" ? "Sound" : job.target === "graded" ? (job.label ?? "Graded clips") : job.target === "test" ? "10 second test" : job.label || "Clip");
  else if (project && job.target) {
    // a 360 camera's files are its own; what is looked for in the picture is an angle's
    for (const cam of (job.kind === "video" || job.kind === "people" ? allRows : soundRows)(project)) {
      const byCamera = job.kind === "import" || job.kind === "place";
      if (byCamera && cam.id === job.target) parts.push(cam.label);
      const r = cam.recordings.find((x) => x.id === job.target);
      if (r && !byCamera) {
        parts.push(cam.label);
        parts.push(stemText(recordingLabel(r, cam, project)));
      }
    }
  }
  return parts.join(" · ");
}

/** One row of the Jobs list: what it works on first, then the job ("GOPRO 1 · preview", "Song 1 · Drop 1 · save the video"). */
export function jobShort(job: Job, project: Project | null): string {
  const title = jobTitle(job, project);
  const kind = KIND_LABEL[job.kind];
  if (title === kind) return kind;
  const rest = title.slice(kind.length + 3);
  const what = job.kind === "render" ? rest : rest.split(" · ")[0];
  return `${what} · ${kind.charAt(0).toLowerCase()}${kind.slice(1)}`;
}

export interface JobStats {
  active: number;
  pct: number;
  /** whole minutes until every job is done, the waiting ones too (0: less than one); null until that can be said honestly */
  etaMin: number | null;
  /** the same for the previews and syncs Import waits for */
  importMin: number | null;
  /** the same for the syncs alone */
  syncMin: number | null;
  /** per running job, whole minutes; absent until its pace is known */
  jobEta: Record<string, number>;
  failed: number;
  cancelled: number;
  groups: JobGroups;
}

const IMPORTING: JobKind[] = ["import", "proxy", "sync", "place"];
const SYNCING: JobKind[] = ["sync", "place"];
/** the minutes count down between the engine's words too */
const TICK_MS = 5000;

interface Times {
  pct: number | null;
  etaMin: number | null;
  importMin: number | null;
  syncMin: number | null;
  jobEta: Record<string, number>;
}
const NO_TIMES: Times = { pct: null, etaMin: null, importMin: null, syncMin: null, jobEta: {} };

/** Stats over the jobs that still belong to `project` (see jobsForProject). */
export function useJobStats(allJobs: Job[], project: Project | null = null): JobStats {
  const jobs = useMemo(() => jobsForProject(allJobs, project), [allJobs, project]);
  const samples = useRef(new Map<string, Sample[]>());
  const ends = useRef(new Map<string, number>());
  const [times, setTimes] = useState<Times>(NO_TIMES);
  const [tick, setTick] = useState(0);
  const busy = jobs.some(isActive);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), TICK_MS);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!busy) {
      samples.current.clear();
      ends.current.clear();
      setTimes(NO_TIMES);
      return;
    }
    const now = Date.now() / 1000;
    const running = jobs.filter((j) => j.status === "running");
    for (const id of samples.current.keys()) if (!running.some((j) => j.id === id)) samples.current.delete(id);
    const seen = new Set<string>();
    const minutes = (key: string, left: number | null): number | null => {
      if (left === null) return null;
      seen.add(key);
      const end = steadyEnd(ends.current.get(key), left, now);
      ends.current.set(key, end);
      return wholeMinutes(end - now);
    };
    const left = new Map<string, number | null>();
    const jobEta: Record<string, number> = {};
    for (const j of running) {
      const mine = (samples.current.get(j.id) ?? []).filter((s) => now - s.t <= RECENT_S);
      // one sample a second is plenty (the engine speaks ten times a second)
      if (!mine.length || now - mine[mine.length - 1].t >= 1) mine.push({ t: now, p: j.progress });
      samples.current.set(j.id, mine);
      const l = jobLeft(j, mine, now);
      left.set(j.id, l);
      const m = minutes(j.id, l);
      if (m !== null) jobEta[j.id] = m;
    }
    const all = batchTime(jobs, left, now);
    const next: Times = {
      pct: all.done === null ? null : runningPct(all.done),
      etaMin: minutes("all", all.left),
      importMin: minutes("import", batchTime(jobs, left, now, IMPORTING).left),
      syncMin: minutes("sync", batchTime(jobs, left, now, SYNCING).left),
      jobEta,
    };
    for (const key of ends.current.keys()) if (!seen.has(key)) ends.current.delete(key);
    setTimes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
  }, [jobs, busy, tick]);

  const dismissed = useDismissedJobs();
  return useMemo(() => {
    const groups = groupJobs(jobs, dismissed);
    const { pct, ...rest } = times;
    return {
      active: jobs.filter(isActive).length,
      pct: pct ?? overallPct(jobs),
      ...rest,
      failed: groups.failed.length,
      cancelled: groups.cancelled.length,
      groups,
    };
  }, [jobs, times, dismissed]);
}

/** Whole minutes one job still takes, for a screen that shows it on its own (saving a video); null until its pace is known. */
export function useJobMinutes(job: Job | null | undefined): number | null {
  const list = useMemo(() => (job ? [job] : []), [job]);
  const { jobEta } = useJobStats(list);
  return job ? (jobEta[job.id] ?? null) : null;
}

// ---- dismissing a failed or cancelled job ------------------------------------------------------------
// The engine keeps a failed job (its Try again, its Details); the app bar's "1 failed" would then stay
// on every screen. Dismissing hides it from the counts and the Failed group, on this Mac only.

const DISMISSED_KEY = "boothsync:jobs:dismissed";
const DISMISSED_MAX = 200;
const NO_DISMISSED: ReadonlySet<string> = new Set();
let dismissedIds: ReadonlySet<string> = readDismissed();
const dismissedSubs = new Set<() => void>();

function readDismissed(): ReadonlySet<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    const ids = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Hide a failed or cancelled job from the counts and the jobs list's Failed group (a newer job for the same target shows again). */
export function dismissJob(id: string): void {
  if (dismissedIds.has(id)) return;
  dismissedIds = new Set([...dismissedIds, id].slice(-DISMISSED_MAX));
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissedIds]));
  } catch {
    /* storage off: dismissed for this session only */
  }
  dismissedSubs.forEach((f) => f());
}

/** The ids dismissed with `dismissJob`, re-rendering when one is added. */
export function useDismissedJobs(): ReadonlySet<string> {
  return useSyncExternalStore(
    (f) => {
      dismissedSubs.add(f);
      return () => dismissedSubs.delete(f);
    },
    () => dismissedIds,
  );
}

/** Tests only: forget every dismissal. */
export function resetDismissedJobs(): void {
  dismissedIds = new Set();
  try {
    localStorage.removeItem(DISMISSED_KEY);
  } catch {
    /* storage off */
  }
  dismissedSubs.forEach((f) => f());
}

/** The newest job of `kind` for `target` (jobs arrive oldest first), or undefined. */
export function latestJob(jobs: Job[], kind: Job["kind"], target: string): Job | undefined {
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].kind === kind && jobs[i].target === target) return jobs[i];
  return undefined;
}

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/client";
import type { Job, JobKind, Project } from "../api/types";
import { recordingLabel, stemText } from "./recordingLabel";
import { soundRows } from "./roomSound";

export const KIND_LABEL: Record<JobKind, string> = { import: "Import", proxy: "Preview", sync: "Sync", probe: "File check", place: "Clock check", analyze: "Music analysis", video: "Footage check", people: "Find people", tracks: "Find tracks", render: "Save as MP4", history: "DJ history", library: "Music folder", lookup: "Song lookup" };

export interface EtaSample {
  /** ms timestamp */
  t: number;
  /** work units finished (a finished job counts 1, a running one its progress) */
  done: number;
  total: number;
}

const ETA_MIN_SPAN_MS = 20_000;
const ETA_WINDOW_MS = 60_000;

/**
 * Whole minutes left, from the progress rate over the samples given (the caller keeps the last 60 s).
 * Null until the samples span 20 s, and when nothing moved: no number beats a made-up number.
 */
export function estimateEta(samples: EtaSample[]): number | null {
  if (samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const span = (last.t - first.t) / 1000;
  if (span * 1000 < ETA_MIN_SPAN_MS) return null;
  const rate = (last.done - first.done) / span;
  if (rate <= 0) return null;
  const remaining = Math.max(0, last.total - last.done);
  return Math.max(1, Math.round(remaining / rate / 60));
}

/**
 * The whole batch's minutes left: the slowest running job's own estimate (jobs run side by side, so the
 * last one to finish sets the time). Pooling every job into one fraction let jobs that finish in seconds
 * (import, music analysis) make a 14-minute proxy look like "~1 min". Null until a running job has an
 * estimate of its own; queued jobs add nothing, since there is nothing honest to say about them yet.
 */
export function overallEta(jobEta: Record<string, number>): number | null {
  const all = Object.values(jobEta);
  return all.length ? Math.max(...all) : null;
}

/**
 * The jobs after a fresh read of the list. The engine keeps its jobs only while it runs, so one that was under way
 * before the read and isn't in the list was lost to a restart: it stays, as failed, rather than vanish without a word.
 */
export function keepLostJobs(before: Job[], fresh: Job[]): Job[] {
  const ids = new Set(fresh.map((j) => j.id));
  const lost = before
    .filter((j) => !ids.has(j.id) && (isActive(j) || j.error_code === "restarted"))
    .map((j): Job => (j.error_code === "restarted" ? j : { ...j, status: "failed", error: null, error_code: "restarted", retryable: j.kind === "proxy" || j.kind === "sync" }));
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

/** Mean progress (0-100) of queued and running jobs. */
export function overallPct(jobs: Job[]): number {
  const active = jobs.filter(isActive);
  if (!active.length) return 0;
  const mean = active.reduce((s, j) => s + Math.min(1, Math.max(0, j.progress)), 0) / active.length;
  return Math.round(mean * 100);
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
  const recs = new Set(soundRows(project).flatMap((c) => c.recordings.map((r) => r.id)));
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
  if (job.kind === "render") parts.push(job.target === "full_set" ? "Full set" : job.target === "audio" ? "Sound" : job.label || "Clip");
  else if (project && job.target) {
    for (const cam of soundRows(project)) {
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

/** One row of the Jobs list: what it works on first, then the job ("GOPRO 1 · preview", "Song 1 · Drop 1 · save as MP4"). */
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
  etaMin: number | null;
  /** per running job, whole minutes; absent until 20 s of data */
  jobEta: Record<string, number>;
  failed: number;
  cancelled: number;
  groups: JobGroups;
}

/** Stats over the jobs that still belong to `project` (see jobsForProject). */
export function useJobStats(allJobs: Job[], project: Project | null = null): JobStats {
  const jobs = useMemo(() => jobsForProject(allJobs, project), [allJobs, project]);
  const perJob = useRef(new Map<string, EtaSample[]>());
  const [etaMin, setEtaMin] = useState<number | null>(null);
  const [jobEta, setJobEta] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!jobs.some(isActive)) {
      perJob.current.clear();
      setEtaMin(null);
      setJobEta((cur) => (Object.keys(cur).length ? {} : cur));
      return;
    }
    const nowMs = Date.now();
    const etas: Record<string, number> = {};
    for (const id of [...perJob.current.keys()]) if (!jobs.some((j) => j.id === id && j.status === "running")) perJob.current.delete(id);
    for (const j of jobs.filter((x) => x.status === "running")) {
      const list = [...(perJob.current.get(j.id) ?? []).filter((x) => nowMs - x.t <= ETA_WINDOW_MS), { t: nowMs, done: j.progress, total: 1 }];
      perJob.current.set(j.id, list);
      const m = estimateEta(list);
      if (m != null) etas[j.id] = m;
    }
    setJobEta(etas);
    setEtaMin(overallEta(etas));
  }, [jobs]);

  const dismissed = useDismissedJobs();
  return useMemo(() => {
    const groups = groupJobs(jobs, dismissed);
    return {
      active: jobs.filter(isActive).length,
      pct: overallPct(jobs),
      etaMin,
      jobEta,
      failed: groups.failed.length,
      cancelled: groups.cancelled.length,
      groups,
    };
  }, [jobs, etaMin, jobEta, dismissed]);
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

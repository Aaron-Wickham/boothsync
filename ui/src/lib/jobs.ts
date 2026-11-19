import { useEffect, useMemo, useRef, useState } from "react";
import type { Job, JobKind, Project } from "../api/types";
import { recordingLabel, stemText } from "./recordingLabel";

export const KIND_LABEL: Record<JobKind, string> = { import: "Import", proxy: "Proxy", sync: "Sync", probe: "Probe", place: "Clock check", analyze: "Music analysis", video: "Footage check", people: "Find people", tracks: "Find tracks" };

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

const isActive = (j: Job) => j.status === "queued" || j.status === "running";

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
  const recs = new Set(project.cameras.flatMap((c) => c.recordings.map((r) => r.id)));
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

export function groupJobs(jobs: Job[]): JobGroups {
  const done = jobs.filter((j) => j.status === "done");
  const current = latestPerTarget(jobs);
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
  if (project && job.target) {
    for (const cam of project.cameras) {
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

  return useMemo(() => {
    const groups = groupJobs(jobs);
    return {
      active: jobs.filter(isActive).length,
      pct: overallPct(jobs),
      etaMin,
      jobEta,
      failed: groups.failed.length,
      cancelled: groups.cancelled.length,
      groups,
    };
  }, [jobs, etaMin, jobEta]);
}

/** The newest job of `kind` for `target` (jobs arrive oldest first), or undefined. */
export function latestJob(jobs: Job[], kind: Job["kind"], target: string): Job | undefined {
  for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].kind === kind && jobs[i].target === target) return jobs[i];
  return undefined;
}

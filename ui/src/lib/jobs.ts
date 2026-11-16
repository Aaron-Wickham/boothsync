import { useEffect, useMemo, useRef, useState } from "react";
import type { Job, JobKind, Project } from "../api/types";

export const KIND_LABEL: Record<JobKind, string> = { import: "Import", proxy: "Proxy", sync: "Sync", probe: "Probe" };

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

const isActive = (j: Job) => j.status === "queued" || j.status === "running";

/** Mean progress (0-100) of queued and running jobs. */
export function overallPct(jobs: Job[]): number {
  const active = jobs.filter(isActive);
  if (!active.length) return 0;
  const mean = active.reduce((s, j) => s + Math.min(1, Math.max(0, j.progress)), 0) / active.length;
  return Math.round(mean * 100);
}

export interface JobGroups {
  running: Job[];
  queued: Job[];
  /** failed, then cancelled: both can be retried */
  failed: Job[];
  /** last 5 only */
  done: Job[];
  doneCount: number;
}

export function groupJobs(jobs: Job[]): JobGroups {
  const done = jobs.filter((j) => j.status === "done");
  return {
    running: jobs.filter((j) => j.status === "running"),
    queued: jobs.filter((j) => j.status === "queued"),
    failed: [...jobs.filter((j) => j.status === "failed"), ...jobs.filter((j) => j.status === "cancelled")],
    done: done.slice(-5),
    doneCount: done.length,
  };
}

const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** "{Kind} · {camera label} · {first file name}". Proxy and sync jobs target a recording; import targets a camera. */
export function jobTitle(job: Job, project: Project | null): string {
  const parts: string[] = [KIND_LABEL[job.kind]];
  if (project && job.target) {
    for (const cam of project.cameras) {
      if (job.kind === "import" && cam.id === job.target) parts.push(cam.label);
      const r = cam.recordings.find((x) => x.id === job.target);
      if (r && job.kind !== "import") {
        parts.push(cam.label);
        if (r.files[0]) parts.push(basename(r.files[0]));
      }
    }
  }
  return parts.join(" · ");
}

export interface JobStats {
  active: number;
  pct: number;
  etaMin: number | null;
  failed: number;
  groups: JobGroups;
}

export function useJobStats(jobs: Job[]): JobStats {
  const samples = useRef<EtaSample[]>([]);
  const [etaMin, setEtaMin] = useState<number | null>(null);

  useEffect(() => {
    if (!jobs.some(isActive)) {
      samples.current = [];
      setEtaMin(null);
      return;
    }
    const counted = jobs.filter((j) => j.status !== "cancelled" && j.status !== "failed");
    const done = counted.reduce((s, j) => s + (j.status === "done" ? 1 : Math.min(1, Math.max(0, j.progress))), 0);
    const now = Date.now();
    samples.current = [...samples.current.filter((s) => now - s.t <= ETA_WINDOW_MS), { t: now, done, total: counted.length }];
    setEtaMin(estimateEta(samples.current));
  }, [jobs]);

  return useMemo(
    () => ({
      active: jobs.filter(isActive).length,
      pct: overallPct(jobs),
      etaMin,
      failed: jobs.filter((j) => j.status === "failed").length,
      groups: groupJobs(jobs),
    }),
    [jobs, etaMin],
  );
}

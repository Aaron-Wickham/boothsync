/**
 * Progress on Import and Sync, kept out of the screens (audit U2, C-031): a tick, up to four a second while jobs run,
 * renders only what draws it. The screen reads `useProjectCore()`; `LiveJobs` around its contents works out the time
 * left; a row reads its own jobs with `useRowJobs`, and is rendered when one of those moved, not when another row's did.
 */
import { createContext, memo, useContext, useRef, type ReactNode } from "react";
import type { Job, Project } from "../api/types";
import { runningPct, useJobStats, type JobStats } from "../lib/jobs";
import { leftText } from "../lib/timeLeft";
import { useProjectCore, useProjectJobs } from "../lib/useProject";
import { ProgressBar } from "./JobProgress";
import { useSteadyStats } from "./useSteadyStats";

const LiveStats = createContext<JobStats | null>(null);

export function LiveJobs({ project, children }: { project: Project; children: ReactNode }) {
  const stats = useSteadyStats(useJobStats(useProjectJobs(), project));
  return <LiveStats.Provider value={stats}>{children}</LiveStats.Provider>;
}

/** The time left and the rest of the numbers, as they are now: read it low in the tree. */
export function useLiveStats(): JobStats {
  const v = useContext(LiveStats);
  if (!v) throw new Error("useLiveStats must be used inside LiveJobs");
  return v;
}

/** Text with the time left in it. */
export function LiveText({ of }: { of: (stats: JobStats) => string }) {
  return <>{of(useLiveStats())}</>;
}

/** Every job, those that are `mine` with their progress: the same list until one of mine moves or any job changes state. */
function useRowJobs(mine: (j: Job) => boolean): Job[] {
  const live = useProjectJobs();
  const { jobs: still } = useProjectCore();
  const last = useRef<{ still: Job[]; moved: Job[]; out: Job[] } | null>(null);
  const moved = live.filter(mine);
  const was = last.current;
  if (was && was.still === still && was.moved.length === moved.length && was.moved.every((j, i) => j === moved[i])) return was.out;
  const out = still.map((j) => moved.find((m) => m.id === j.id) ?? j);
  last.current = { still, moved, out };
  return out;
}

/** drawn again only for its own jobs, or when the screen itself was */
const RowDraw = memo(function RowDraw({ jobs, jobEta, draw }: { jobs: Job[]; jobEta: Record<string, number>; draw: (jobs: Job[], jobEta: Record<string, number>) => ReactNode }) {
  return <>{draw(jobs, jobEta)}</>;
});

/** Draws `children` with the jobs of `ids` (a camera and its recordings) and the minutes each has left. */
export function RowJobs({ ids, children }: { ids: string[]; children: (jobs: Job[], jobEta: Record<string, number>) => ReactNode }) {
  const jobs = useRowJobs((j) => j.target !== null && ids.includes(j.target));
  const { jobEta } = useLiveStats();
  return <RowDraw jobs={jobs} jobEta={jobEta} draw={children} />;
}

const SETS_OWN: ReadonlySet<Job["kind"]> = new Set(["analyze", "tracks", "lookup", "library", "history"]);
/** The same with the jobs that are the set's, not a recording's: finding the tracks, the music folder. */
export function SetJobs({ children }: { children: (jobs: Job[]) => ReactNode }) {
  const jobs = useRowJobs((j) => SETS_OWN.has(j.kind));
  return <RowDraw jobs={jobs} jobEta={NO_ETA} draw={children} />;
}
const NO_ETA: Record<string, number> = {};

/** The job as it is now, for one that came from the screen's list. */
export function useLiveJob(): (job: Job) => Job {
  const live = useProjectJobs();
  return (job) => live.find((x) => x.id === job.id) ?? job;
}

/** How far one sync is, as it goes. */
export function SyncBar({ job, label }: { job: Job; label: string }) {
  return <ProgressBar pct={runningPct(useLiveJob()(job).progress)} label={label} />;
}

/** The minutes one sync has left, once its pace is known. */
export function SyncLeft({ job }: { job: Job }) {
  const min = useLiveStats().jobEta[job.id];
  return min === undefined ? null : <span className="muted">{` ${leftText(min)}`}</span>;
}

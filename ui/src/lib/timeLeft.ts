import type { Job, JobKind } from "../api/types";

/**
 * How long the jobs under way still take. One rule for every bar and every "min left": a running job goes by its own
 * pace so far; a waiting one by its footage's length and the pace this Mac shows; the whole batch by laying them out
 * in the lanes the engine runs them in. Null whenever there is nothing honest to say yet.
 */

/** A running job's progress at a moment (s). */
export interface Sample {
  t: number;
  p: number;
}

/** Seconds of work for one second of footage, on the Mac this was measured on: only their proportions matter. */
const PACE: Partial<Record<JobKind, number>> = { proxy: 0.23, video: 0.015, people: 0.06, follow: 0.06, sync: 0.02, analyze: 0.12, tracks: 0.06, render: 0.5 };
/** jobs that take seconds whatever they work on */
const SHORT: Partial<Record<JobKind, number>> = { import: 5, place: 5, probe: 2, split: 20, join: 30, light: 60 };
/** The engine's lanes (jobs/queue.py): how many jobs run side by side in each. */
const LANE: Record<JobKind, string> = { proxy: "default", video: "default", people: "default", follow: "default", render: "default", probe: "default", analyze: "analysis", tracks: "analysis", import: "import", sync: "sync", place: "sync", library: "music", history: "music", lookup: "music", split: "import", join: "import", light: "analysis" };
const WORKERS: Record<string, number> = { default: 2, sync: 2, analysis: 1, import: 1, music: 1 };

/** a job must have run this long, or come this far, before its pace says anything */
const MIN_RUN_S = 12;
const MIN_PROGRESS = 0.01;
/** the pace of the last while counts as much as the pace so far: other jobs start and end beside it */
export const RECENT_S = 90;
const MIN_RECENT_S = 20;

const isActive = (j: Job) => j.status === "queued" || j.status === "running";

/** Seconds a running job still takes, by its own pace; null while it is too new, or hasn't moved. */
export function jobLeft(job: Job, samples: Sample[], now: number): number | null {
  const p = Math.min(1, job.progress);
  if (p >= 1) return 0;
  const began = job.started_at ?? samples[0]?.t;
  if (began === undefined) return null;
  const ran = now - began;
  // the first thing seen of an engine without `started_at` may be halfway through: count from there
  const from = job.started_at != null ? 0 : (samples[0]?.p ?? 0);
  if (ran < MIN_RUN_S || p - from < MIN_PROGRESS) return null;
  const sofar = ((1 - p) * ran) / (p - from);
  const recent = samples.filter((s) => now - s.t <= RECENT_S);
  const first = recent[0];
  if (!first || now - first.t < MIN_RECENT_S || p <= first.p) return sofar;
  return (sofar + ((1 - p) * (now - first.t)) / (p - first.p)) / 2;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** A job's own work: its footage's length, each second as heavy as its picture is big. */
const load = (j: Job) => (j.work_s ? j.work_s * (j.weight ?? 1) : null);

/** Seconds of work per second of footage for a kind here and now: this kind's own when some ran, else what the others say about this Mac. */
function paces(jobs: Job[], left: Map<string, number | null>, now: number): (k: JobKind) => number | null {
  const own = new Map<JobKind, number[]>();
  for (const j of jobs) {
    if (!j.work_s || j.started_at == null) continue;
    const l = left.get(j.id);
    const took = j.status === "done" && j.ended_at != null ? j.ended_at - j.started_at : j.status === "running" && l != null ? now - j.started_at + l : null;
    if (took !== null) own.set(j.kind, [...(own.get(j.kind) ?? []), took / (load(j) as number)]);
  }
  const speeds = [...own].flatMap(([k, xs]) => (PACE[k] ? [median(xs) / PACE[k]] : []));
  const speed = speeds.length ? median(speeds) : null;
  return (k) => {
    const xs = own.get(k);
    if (xs) return median(xs);
    const usual = PACE[k];
    return usual && speed !== null ? usual * speed : null;
  };
}

/** The jobs of the batch under way: those active, and the finished ones they ran on from without a pause. */
export function batchOf(jobs: Job[]): Job[] {
  const active = jobs.filter(isActive);
  if (!active.length) return [];
  let from = Math.min(...active.map((j) => j.created_at ?? Infinity));
  const batch = new Set(active);
  const done = jobs.filter((j) => j.status === "done" && j.ended_at != null).sort((a, b) => (b.ended_at as number) - (a.ended_at as number));
  for (const j of done) {
    if ((j.ended_at as number) + 1 < from) break;
    batch.add(j);
    from = Math.min(from, j.created_at ?? Infinity);
  }
  return jobs.filter((j) => batch.has(j));
}

/** Takes out the one that is ready first. */
function next<T extends { at: number }>(list: T[]): T | undefined {
  const i = list.reduce((min, f, k) => (f.at < list[min].at ? k : min), 0);
  return list.splice(i, 1)[0];
}

export interface BatchTime {
  /** seconds until the last job is done; null while any part of it is unknown */
  left: number | null;
  /** 0-1: how much of the batch's work is done, each job counted by how long it takes; null when that isn't known */
  done: number | null;
}

/** The time a batch (or its jobs of `kinds` only) still takes. */
export function batchTime(all: Job[], left: Map<string, number | null>, now: number, kinds?: JobKind[]): BatchTime {
  const pace = paces(all, left, now);
  const jobs = batchOf(all).filter((j) => !kinds || kinds.includes(j.kind));
  const length = (k: JobKind, work: number | null | undefined) => {
    if (SHORT[k]) return SHORT[k];
    const per = pace(k);
    return work && per !== null ? work * per : null;
  };
  let known = true;
  let total = 0;
  let worked = 0;
  const lanes = new Map<string, number[]>();
  const lane = (k: JobKind) => {
    const name = LANE[k];
    if (!lanes.has(name)) lanes.set(name, []);
    return lanes.get(name) as number[];
  };
  // what a job starts when it is done (a preview: its footage check, then finding people) is work to come too
  const follows: { at: number; work: number; kinds: JobKind[] }[] = [];
  const follow = (j: Job, at: number) => {
    if (j.then?.length && j.work_s && !kinds) follows.push({ at, work: j.work_s, kinds: j.then });
  };
  for (const j of jobs) {
    if (j.status === "done") {
      const took = j.started_at != null && j.ended_at != null ? j.ended_at - j.started_at : 0;
      total += took;
      worked += took;
    } else if (j.status === "running") {
      const ran = Math.max(0, now - (j.started_at ?? now));
      // too new to go by itself: as a waiting one, less what it has run
      const usual = length(j.kind, load(j));
      const l = left.get(j.id) ?? (usual === null ? null : Math.max(usual - ran, usual / 10));
      if (l === null) known = false;
      else {
        // as far as its own bar says, so one job alone and the batch show the same percent
        const p = Math.min(1, j.progress);
        const all = left.get(j.id) != null && p < 1 ? l / (1 - p) : ran + l;
        total += all;
        worked += all - l;
        lane(j.kind).push(l);
        follow(j, l);
      }
    }
  }
  const put = (k: JobKind, takes: number, ready = 0) => {
    const ends = lane(k);
    const n = WORKERS[LANE[k]];
    // the worker that is free first: the n-th latest end so far
    const free = ends.length < n ? 0 : [...ends].sort((a, b) => b - a)[n - 1];
    const end = Math.max(free, ready) + takes;
    ends.push(end);
    total += takes;
    return end;
  };
  for (const j of jobs) {
    if (j.status !== "queued") continue;
    const takes = length(j.kind, load(j));
    if (takes === null) known = false;
    else follow(j, put(j.kind, takes));
  }
  // first ready, first served
  for (let f = next(follows); f; f = next(follows)) {
    const [kind, ...rest] = f.kinds;
    const takes = length(kind, f.work);
    if (takes === null) continue;
    const at = put(kind, takes, f.at);
    if (rest.length) follows.push({ at, work: f.work, kinds: rest });
  }
  if (!known || !jobs.some(isActive)) return { left: null, done: null };
  return { left: Math.max(0, ...[...lanes.values()].flat()), done: total > 0 ? worked / total : null };
}

/**
 * The moment something ends, held steady: a new estimate a little off the last one is the same answer (the minutes count
 * down on their own, they don't jump between 21 and 24); one that is well off replaces it.
 */
export function steadyEnd(before: number | undefined, left: number, now: number): number {
  const end = now + left;
  if (before === undefined || before <= now) return end;
  return Math.abs(end - before) > Math.max(20, 0.15 * left) ? end : before;
}

/** Whole minutes for a number of seconds: 0 is "less than a minute". */
export const wholeMinutes = (s: number) => (s < 50 ? 0 : Math.max(1, Math.round(s / 60)));

/** "less than a minute", "12 min", "1 h 10 min" */
export function minutesText(min: number): string {
  if (min < 1) return "less than a minute";
  if (min < 60) return `${min} min`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
}
/** "About 12 min left", "Less than a minute left" */
export const leftText = (min: number) => (min < 1 ? "Less than a minute left" : `About ${minutesText(min)} left`);

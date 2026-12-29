import { OFFLINE_EVENT } from "./offline";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isAborted, ownChanges } from "../api/client";
import type { Job, Project } from "../api/types";
import { useEngineEvents } from "./engine";
import { jobStatusKey, keepLostJobs } from "./jobs";
import { useAbortScope } from "./useAbortScope";
import { supersede } from "./seq";

export interface ProjectState {
  project: Project | null;
  /** every job as last heard, progress included; changes up to four times a second while jobs run */
  jobs: Job[];
  /**
   * The same jobs, but the list only changes when a job is added, removed or changes state (queued,
   * running, done, failed, cancelled, its error): progress ticks leave it alone, so `progress` in it is
   * as of the last such change. For everything that asks "is it running / did it fail", not "how far".
   */
  jobStatuses: Job[];
  /** First load in flight (no data yet). */
  loading: boolean;
  /** 404 not_found: the project is gone. */
  notFound: boolean;
  /** 404 project_offline: the project folder can't be reached (drive unplugged). */
  offline: boolean;
  /** The offline project's folder, from the projects list, when known. */
  offlineFolder: string | null;
  /** Last load error when there is no data to show. */
  error: ApiError | null;
  /** Resolves with the fresh project, or null when the request failed or was superseded. */
  refetch: () => Promise<Project | null>;
  /** Merge a job returned by a mutation (cancel, retry) without waiting for the socket. */
  upsertJob: (job: Job) => void;
}

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));
const TERMINAL = ["done", "failed", "cancelled"];

/** Job events are drawn at most this often (audit U2): the first one at once, the rest of a burst together. */
export const JOB_BATCH_MS = 250;
/** How long after one of our own changes settled its `project_changed` echo may still arrive. */
const OWN_ECHO_MS = 1500;

const upsert = (cur: Job[], job: Job) => (cur.some((j) => j.id === job.id) ? cur.map((j) => (j.id === job.id ? job : j)) : [...cur, job]);

/**
 * Project and its jobs, kept current: applies `job` events, refetches on `project_changed` for this
 * project, on reconnect, on window focus, and when a job finishes (a sync result just landed).
 * Last known data stays on screen if a refetch fails.
 *
 * What it costs (audit U2, U3):
 * - Job events are batched: a burst of progress ticks (ten a second per job) becomes one update per
 *   `JOB_BATCH_MS`. A job changing state is never held back.
 * - `jobStatuses` and `project` keep their identity when nothing in them changed (a refetch that
 *   reads the same project hands back the same object), so what depends on them isn't redone.
 * - `project_changed` reads the project, not the jobs (job events carry those), and is skipped when
 *   it is the echo of this window's own change and a read started after that change already has it.
 */
export function useProject(id: string): ProjectState {
  const [project, setProjectState] = useState<Project | null>(null);
  const [jobs, setJobsState] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [offline, setOffline] = useState(false);
  const [offlineFolder, setOfflineFolder] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const seq = useRef(0);
  const jobsSeq = useRef(0);
  const idRef = useRef(id);
  idRef.current = id;
  const read = useAbortScope(id);

  /** the project as drawn, and its JSON: a read that brings the same project keeps the same object */
  const projectRef = useRef<{ project: Project | null; json: string }>({ project: null, json: "" });
  const setProject = useCallback((p: Project | null) => {
    if (p === null) {
      projectRef.current = { project: null, json: "" };
      setProjectState(null);
      return null;
    }
    const json = JSON.stringify(p);
    if (projectRef.current.project && projectRef.current.json === json) return projectRef.current.project;
    projectRef.current = { project: p, json };
    setProjectState(p);
    return p;
  }, []);

  /** the jobs as last heard (ahead of what is drawn while a batch waits) */
  const latest = useRef<Job[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlush = useRef(-Infinity);
  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    lastFlush.current = Date.now();
    setJobsState(latest.current);
  }, []);
  /** Take the jobs: drawn now when `now` (a state change, a fresh list) or when the last draw is old enough, else with the batch. */
  const setJobs = useCallback(
    (next: Job[], now: boolean) => {
      latest.current = next;
      // the wall clock, like the time-left estimate; a clock that stepped back must not hold a batch for hours
      const wait = lastFlush.current + JOB_BATCH_MS - Date.now();
      if (now || wait <= 0 || wait > JOB_BATCH_MS) flush();
      else timer.current ??= setTimeout(flush, wait);
    },
    [flush],
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  /** when the last project read was started (performance.now()) */
  const readStartedAt = useRef(-Infinity);
  /** the own change (by its settle time) whose echo was already skipped */
  const echoTaken = useRef<number | null>(null);

  const loadProject = useCallback((): Promise<Project | null> => {
    const mine = ++seq.current;
    readStartedAt.current = performance.now();
    return Promise.resolve()
      .then(() => read(() => api.getProject(idRef.current)))
      .then(
        (p) => {
          if (mine !== seq.current) return null;
          const kept = setProject(p);
          setNotFound(false);
          setOffline(false);
          setError(null);
          setLoading(false);
          return kept;
        },
        (e) => {
          if (mine !== seq.current || isAborted(e)) return null;
          const err = asApiError(e);
          if (err.code === "project_offline") {
            setOffline(true);
            setNotFound(false);
            api.listProjects().then(
              (list) => mine === seq.current && setOfflineFolder(list.find((s) => s.id === idRef.current)?.folder ?? null),
              () => {},
            );
          } else if (err.status === 404) setNotFound(true);
          else setError(err);
          setLoading(false);
          return null;
        },
      );
  }, [read, setProject]);

  const loadJobs = useCallback((): Promise<void> => {
    const mine = ++jobsSeq.current;
    const before = new Set(latest.current.map((j) => j.id)); // a job started while the read is out isn't lost
    return Promise.resolve()
      .then(() => read(() => api.projectJobs(idRef.current)))
      .then(
        (j) => {
          if (mine === jobsSeq.current) setJobs(keepLostJobs(latest.current.filter((x) => before.has(x.id)), j), true);
        },
        () => {}, // the project read reports what went wrong; the jobs keep arriving as events
      );
  }, [read, setJobs]);

  /** the project and the whole job list (mount, reconnect, focus, and when a screen asks) */
  const refetch = useCallback(() => {
    const jobsDone = loadJobs();
    return loadProject().then((p) => jobsDone.then(() => p));
  }, [loadProject, loadJobs]);

  useEffect(() => {
    setProject(null);
    latest.current = [];
    setJobsState([]);
    setLoading(true);
    setNotFound(false);
    setOffline(false);
    setOfflineFolder(null);
    setError(null);
    void refetch();
    return () => {
      supersede(seq);
      supersede(jobsSeq);
    };
  }, [id, refetch, setProject]);

  useEffect(() => {
    const onFocus = () => void refetch();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refetch]);

  // a save found the folder gone (moved, or its drive unplugged): read the project once, and the screen says so
  const asking = useRef(false);
  useEffect(() => {
    if (offline) return;
    const onGone = () => {
      if (asking.current) return; // this read's own answer
      asking.current = true;
      void refetch().finally(() => (asking.current = false));
    };
    window.addEventListener(OFFLINE_EVENT, onGone);
    return () => window.removeEventListener(OFFLINE_EVENT, onGone);
  }, [offline, refetch]);

  const upsertJob = useCallback(
    (job: Job) => {
      const was = latest.current.find((j) => j.id === job.id);
      // a new job or a new state shows at once; a progress tick waits for the batch
      setJobs(upsert(latest.current, job), !was || was.status !== job.status || was.error !== job.error);
    },
    [setJobs],
  );

  useEngineEvents((e) => {
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed" && e.project_id === idRef.current) {
      // our own change, settled, and a read started after it: that read has the change in it already
      // (one event per change: a second one inside the window is something else, and is read)
      const own = ownChanges(idRef.current);
      const covered =
        own.out === 0 &&
        own.settledAt !== null &&
        own.settledAt !== echoTaken.current &&
        performance.now() - own.settledAt <= OWN_ECHO_MS &&
        readStartedAt.current >= own.settledAt;
      if (covered) echoTaken.current = own.settledAt;
      else void loadProject();
    } else if (e.type === "job" && e.job.project_id === idRef.current) {
      upsertJob(e.job);
      if (TERMINAL.includes(e.job.status)) void loadProject();
    }
  });

  // the same list for as long as no job was added, removed or changed state
  const steady = useRef<{ key: string; jobs: Job[] }>({ key: "", jobs: [] });
  const key = jobStatusKey(jobs);
  if (steady.current.key !== key || (jobs.length === 0 && steady.current.jobs.length !== 0)) steady.current = { key, jobs };
  const jobStatuses = steady.current.jobs;

  return useMemo(
    () => ({ project, jobs, jobStatuses, loading, notFound, offline, offlineFolder, error, refetch, upsertJob }),
    [project, jobs, jobStatuses, loading, notFound, offline, offlineFolder, error, refetch, upsertJob],
  );
}

/** What a screen inside ProjectShell gets from `useProjectCore`: everything but the progress ticks. */
export interface ProjectCoreValue extends Omit<ProjectState, "jobs"> {
  project: Project;
  /** Engine unreachable: last known data is shown; disable mutating controls. */
  readOnly: boolean;
  /**
   * Here `jobs` is `jobStatuses`: it changes when a job changes state, not on progress. For progress
   * (a bar, a percentage, an estimate) use `useProjectJobs()`.
   */
  jobs: Job[];
}

export interface ProjectContextValue extends ProjectState {
  project: Project;
  /** Engine unreachable: last known data is shown; disable mutating controls. */
  readOnly: boolean;
}

/**
 * The project without the progress ticks: its value changes when the project, a job's state, or the
 * load state changes. Read it with `useProjectCore()`.
 */
export const ProjectContext = createContext<ProjectCoreValue | null>(null);
/** The jobs with their progress: changes up to four times a second while jobs run. Read it with `useProjectJobs()`. */
export const JobsContext = createContext<Job[] | null>(null);

/**
 * For screens rendered inside ProjectShell. Always has a project. Does not re-render on job progress:
 * its `jobs` change only when a job changes state. A screen that draws progress reads
 * `useProjectJobs()` too, in the component that draws it.
 */
export function useProjectCore(): ProjectCoreValue {
  const v = useContext(ProjectContext);
  if (!v) throw new Error("useProjectCore must be used inside ProjectShell");
  return v;
}

/** The project's jobs with live progress. Re-renders the caller up to four times a second while jobs run: call it low in the tree. */
export function useProjectJobs(): Job[] {
  const v = useContext(JobsContext);
  if (!v) throw new Error("useProjectJobs must be used inside ProjectShell");
  return v;
}

/**
 * The project with live jobs, as before the two were split: `jobs` carries progress, so the caller
 * re-renders with every batch of job events. Kept for the screens that draw progress themselves
 * (Import, Sync); a screen that doesn't should move to `useProjectCore()`.
 */
export function useProjectContext(): ProjectContextValue {
  const core = useContext(ProjectContext);
  const jobs = useContext(JobsContext);
  if (!core || !jobs) throw new Error("useProjectContext must be used inside ProjectShell");
  return useMemo(() => ({ ...core, jobs, jobStatuses: core.jobStatuses }), [core, jobs]);
}

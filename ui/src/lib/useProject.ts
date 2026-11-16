import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Job, Project } from "../api/types";
import { useEngineEvents } from "./engine";

export interface ProjectState {
  project: Project | null;
  jobs: Job[];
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

/**
 * Project and its jobs, kept current: applies `job` events, refetches on `project_changed` for this
 * project, on reconnect, on window focus, and when a job finishes (a sync result just landed).
 * Last known data stays on screen if a refetch fails.
 */
export function useProject(id: string): ProjectState {
  const [project, setProject] = useState<Project | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [offline, setOffline] = useState(false);
  const [offlineFolder, setOfflineFolder] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const seq = useRef(0);
  const idRef = useRef(id);
  idRef.current = id;

  const refetch = useCallback(() => {
    const mine = ++seq.current;
    return Promise.all([api.getProject(idRef.current), api.projectJobs(idRef.current)]).then(
      ([p, j]) => {
        if (mine !== seq.current) return null;
        setProject(p);
        setJobs(j);
        setNotFound(false);
        setOffline(false);
        setError(null);
        setLoading(false);
        return p;
      },
      (e) => {
        if (mine !== seq.current) return null;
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
  }, []);

  useEffect(() => {
    setProject(null);
    setJobs([]);
    setLoading(true);
    setNotFound(false);
    setOffline(false);
    setOfflineFolder(null);
    setError(null);
    void refetch();
    return () => {
      seq.current++;
    };
  }, [id, refetch]);

  useEffect(() => {
    const onFocus = () => void refetch();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refetch]);

  const upsertJob = useCallback((job: Job) => {
    setJobs((cur) => (cur.some((j) => j.id === job.id) ? cur.map((j) => (j.id === job.id ? job : j)) : [...cur, job]));
  }, []);

  useEngineEvents((e) => {
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed" && e.project_id === idRef.current) void refetch();
    else if (e.type === "job" && e.job.project_id === idRef.current) {
      upsertJob(e.job);
      if (TERMINAL.includes(e.job.status)) void refetch();
    }
  });

  return { project, jobs, loading, notFound, offline, offlineFolder, error, refetch, upsertJob };
}

export interface ProjectContextValue extends ProjectState {
  project: Project;
  /** Engine unreachable: last known data is shown; disable mutating controls. */
  readOnly: boolean;
}

export const ProjectContext = createContext<ProjectContextValue | null>(null);

/** For screens rendered inside ProjectShell. Always has a project. */
export function useProjectContext(): ProjectContextValue {
  const v = useContext(ProjectContext);
  if (!v) throw new Error("useProjectContext must be used inside ProjectShell");
  return v;
}

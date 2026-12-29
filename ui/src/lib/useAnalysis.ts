import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isAborted } from "../api/client";
import type { AnalysisView, Job } from "../api/types";
import { useEngineEvents } from "./engine";
import { COPY, hasData } from "./songMap";
import { useAbortScope } from "./useAbortScope";
import { supersede } from "./seq";

export interface AnalysisHook {
  /** The last GET response (kept on screen when a refetch fails); null before the first one. */
  view: AnalysisView | null;
  /** The last GET failed (the previous view, if any, stays). */
  error: ApiError | null;
  refetch: () => Promise<AnalysisView | null>;
  /** POST /analysis (Re-run analysis / Retry). Rejects with the ApiError. */
  reanalyze: () => Promise<Job>;
  /** Take a view the engine answered with (a PATCH response); an older GET still in flight is dropped. */
  accept: (v: AnalysisView) => void;
}

/** The waits before a result that couldn't be read is asked for again: nothing else would ask, as no job event follows the last. */
export const RETRY_MS = [1000, 3000, 10_000];
const TERMINAL = ["done", "failed", "cancelled"];
const live = (v: AnalysisView | null) => typeof v?.progress === "number";
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "Music analysis done: 9 drops, 1 song." / "Music analysis failed: …" for the polite live region. */
export function analysisAnnouncement(v: AnalysisView, outcome: "done" | "failed"): string | null {
  if (outcome === "done" && hasData(v) && v.status !== "failed")
    return `Music analysis done: ${plural(v.drops.filter((d) => d.visible).length, "drop")}, ${plural(v.songs.length, "song")}.`;
  if (v.status !== "failed") return null;
  if (v.code === "model_unavailable") return `Music analysis failed: ${COPY.modelUnavailable}`;
  if (v.code === "model_download_failed") return `Music analysis failed: ${COPY.modelDownload}`;
  if (v.code === "unreadable_analysis") return `Music analysis failed: ${COPY.unreadable}`;
  const why = v.detail?.split("\n")[0].trim();
  return `Music analysis failed${why ? `: ${why}` : ""}${why?.endsWith(".") ? "" : "."}`;
}

/**
 * The project's music analysis (GET /analysis), kept current: fetched on mount, when the master
 * changes, on reconnect and on every analyze job event that changes the job's state. Progress ticks
 * of the job the view already follows are merged from the event itself (no GET per tick). A
 * finished job is announced with its result once the refetch lands.
 */
export function useAnalysis(
  projectId: string,
  opts: { masterKey: string; onAnnounce?: (text: string) => void },
): AnalysisHook {
  const [view, setView] = useState<AnalysisView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const viewRef = useRef<AnalysisView | null>(null);
  viewRef.current = view;
  const seq = useRef(0);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const announce = useRef(opts.onAnnounce);
  announce.current = opts.onAnnounce;
  /** set by a terminal job event; spoken when the refetch it triggered lands */
  const pending = useRef<"done" | "failed" | null>(null);
  /** the job ended and its result isn't here yet: the tries made, and the wait before the next */
  const tries = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const again = useRef(() => {});
  /** reads end with the project (and master) they were for */
  const read = useAbortScope(`${projectId}\u0000${opts.masterKey}`);

  const refetch = useCallback(() => {
    const mine = ++seq.current;
    clearTimeout(timer.current);
    // a client without getAnalysis (or one that throws) is a failed GET, never a crash
    return Promise.resolve()
      .then(() => read(() => api.getAnalysis(idRef.current)))
      .then(
        (v) => {
          if (mine !== seq.current) return null;
          setView(v);
          setError(null);
          tries.current = null;
          const outcome = pending.current;
          if (outcome && !live(v)) {
            pending.current = null;
            const text = analysisAnnouncement(v, outcome);
            if (text) announce.current?.(text);
          }
          return v;
        },
        (e) => {
          if (mine !== seq.current || isAborted(e)) return null;
          setError(e instanceof ApiError ? e : new ApiError(0, "unknown", String(e)));
          const left = tries.current;
          if (left !== null && left < RETRY_MS.length) {
            tries.current = left + 1;
            timer.current = setTimeout(() => again.current(), RETRY_MS[left]);
          }
          return null;
        },
      );
  }, [read]);
  again.current = () => void refetch();

  useEffect(() => {
    setView(null);
    setError(null);
    pending.current = null;
    tries.current = null;
    void refetch();
    return () => {
      supersede(seq);
      clearTimeout(timer.current);
    };
    // a new master (path or online state) gets a fresh view: the engine queues its analysis on GET
  }, [projectId, opts.masterKey, refetch]);

  useEngineEvents((e) => {
    if (e.type === "reconnected") {
      void refetch();
      return;
    }
    if (e.type !== "job" || e.job.kind !== "analyze" || e.job.project_id !== idRef.current) return;
    const j = e.job;
    const v = viewRef.current;
    if (TERMINAL.includes(j.status)) {
      pending.current = j.status === "done" ? "done" : j.status === "failed" ? "failed" : null;
      tries.current = 0;
      void refetch();
      return;
    }
    const follows = v !== null && v.job_id === j.id && live(v) && !(v.status === "pending" && j.status === "running");
    if (!follows) {
      void refetch();
      return;
    }
    setView((cur) => (cur && cur.job_id === j.id ? { ...cur, progress: j.progress, message: j.message } : cur));
  });

  const reanalyze = useCallback(async () => {
    const job = await api.reanalyze(idRef.current);
    void refetch();
    return job;
  }, [refetch]);

  const accept = useCallback((v: AnalysisView) => {
    seq.current++;
    clearTimeout(timer.current);
    setView(v);
    setError(null);
    // a finished run's result was still on its way: this answer may be from before it, so it is asked for again
    if (tries.current !== null) void refetch();
  }, [refetch]);

  return useMemo(() => ({ view, error, refetch, reanalyze, accept }), [view, error, refetch, reanalyze, accept]);
}

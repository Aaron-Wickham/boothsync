/**
 * MP4 renders (engine POST …/export/render, a job of kind "render"): start one for the full set or a clip, follow
 * its progress through the project's live jobs (the same jobs the Jobs button shows), cancel it, and read the
 * finished file once it is done. Keyed by what is rendered: "full_set" or a clip id (the job's target), so a render
 * started before the panel opened is picked up too.
 */
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, ApiError, renderResult, startRender, videoApi } from "../api/client";
import { exportErrorText, type ErrorWords } from "./exportPanel";
import type { Exists, Job, RenderResult, SoundFile, VideoFor } from "../api/types";
import { useToast } from "../ui/Toast";
import { JobsContext } from "./useProject";

export const FULL_SET = "full_set";
/** the full set's sound on its own */
export const SOUND = "audio";
/** the clips an editors' file points at when they are to be graded already */
export const GRADED = "graded";
/** ten seconds of a video, to judge its settings by */
export const TEST = "test";

export interface RenderState {
  /** the newest render job for this key, live */
  job: Job | null;
  /** the finished file (once the job is done and the engine said where) */
  result: RenderResult | null;
  /** asking the engine to start it */
  starting: boolean;
  /** asking the engine to put it in line */
  adding: boolean;
  /** the start was refused: a plain line, the engine's words under Details */
  error: ErrorWords | null;
}

export type Queued = true | "waiting";
export const queuedText = (q: Queued) => (q === true ? "Added to the queue. It's in Jobs." : "Added to the queue. Press Continue in Jobs to start it.");

export interface Renders {
  state: (key: string) => RenderState;
  /** queued or running */
  active: (key: string) => boolean;
  /** `sound`: the kind of file, for SOUND. `exists`: what to do when the full set's file is there; resolves to the
   * engine's refusal when it asks (file_exists), for the panel to ask with. `onJob` hears the job, once it has started. */
  start: (key: string, sound?: SoundFile, exists?: Exists, onJob?: (job: Job) => void) => Promise<ApiError | null>;
  /** Put the set or a clip at the end of the line, as it is now. True once it is there, "waiting" when the line waits for Continue; as `start` when refused. */
  queue: (key: string, exists?: Exists) => Promise<ApiError | Queued | false>;
  /** save the 10 seconds from `t` (TEST) */
  test: (what: { for: VideoFor; clip_id?: string; t: number }) => Promise<void>;
  cancel: (key: string) => void;
  /** take a refused start's line away: what it was about has changed */
  forget: (key: string) => void;
}

const NO_JOBS: Job[] = [];
const isActive = (j: Job | null) => !!j && (j.status === "queued" || j.status === "running");

export function useRenders(projectId: string): Renders {
  // outside a project shell (tests) there are no live jobs: the start's own answer stands in
  const live = useContext(JobsContext) ?? NO_JOBS;
  const [started, setStarted] = useState<Record<string, Job>>({});
  const [results, setResults] = useState<Record<string, RenderResult>>({});
  const [starting, setStarting] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, ErrorWords>>({});
  const toast = useToast();
  const asked = useRef(new Set<string>());

  const jobFor = useCallback(
    (key: string): Job | null => {
      const own = started[key];
      // the start's own answer stands in until the live jobs have it; from then on the newest of them is shown
      if (own && !live.some((j) => j.id === own.id)) return own;
      for (let i = live.length - 1; i >= 0; i--) if (live[i].kind === "render" && live[i].target === key && !(live[i].later && live[i].status === "queued")) return live[i];
      return null;
    },
    [live, started],
  );

  // a finished render: ask once where its file is
  useEffect(() => {
    const done = [...live.filter((j) => j.kind === "render"), ...Object.values(started)].filter((j) => j.target !== GRADED && (live.find((x) => x.id === j.id) ?? j).status === "done");
    for (const j of done) {
      if (asked.current.has(j.id)) continue;
      asked.current.add(j.id);
      Promise.resolve()
        .then(() => renderResult(projectId, j.id))
        .then(
        (r) => setResults((cur) => ({ ...cur, [j.id]: r })),
        () => asked.current.delete(j.id),
      );
    }
  }, [live, started, projectId]);

  const start = useCallback(
    async (key: string, sound: SoundFile = "wav", exists: Exists = "ask", onJob?: (job: Job) => void) => {
      setStarting((s) => ({ ...s, [key]: true }));
      setErrors(({ [key]: _gone, ...rest }) => rest);
      try {
        const job = await startRender(projectId, key === FULL_SET ? { full_set: true, exists } : key === SOUND ? { audio: sound, exists } : key === GRADED ? { graded: true } : { clip_id: key });
        setStarted((s) => ({ ...s, [key]: job }));
        onJob?.(job);
      } catch (e) {
        if (e instanceof ApiError && e.code === "file_exists") return e;
        setErrors((cur) => ({ ...cur, [key]: exportErrorText(e) }));
      } finally {
        setStarting(({ [key]: _gone, ...rest }) => rest);
      }
      return null;
    },
    [projectId],
  );

  const queue = useCallback(
    async (key: string, exists: Exists = "ask") => {
      setAdding((s) => ({ ...s, [key]: true }));
      setErrors(({ [key]: _gone, ...rest }) => rest);
      try {
        const job = await startRender(projectId, key === FULL_SET ? { full_set: true, exists, later: true } : { clip_id: key, later: true });
        return job.status ? true : "waiting"; // no job yet: the line is held since a restart
      } catch (e) {
        if (e instanceof ApiError && e.code === "file_exists") return e;
        setErrors((cur) => ({ ...cur, [key]: exportErrorText(e) }));
        return false;
      } finally {
        setAdding(({ [key]: _gone, ...rest }) => rest);
      }
    },
    [projectId],
  );

  const test = useCallback(
    async (what: { for: VideoFor; clip_id?: string; t: number }) => {
      setStarting((s) => ({ ...s, [TEST]: true }));
      setErrors(({ [TEST]: _gone, ...rest }) => rest);
      try {
        const job = await videoApi.test(projectId, what);
        setStarted((s) => ({ ...s, [TEST]: job }));
      } catch (e) {
        setErrors((cur) => ({ ...cur, [TEST]: exportErrorText(e) }));
      } finally {
        setStarting(({ [TEST]: _gone, ...rest }) => rest);
      }
    },
    [projectId],
  );

  const cancel = useCallback(
    (key: string) => {
      const job = jobFor(key);
      if (!job || !isActive(job)) return;
      const stop = () =>
        void api.cancelJob(job.id).catch(() => toast("Couldn't stop it. It's still saving.", { action: { label: "Try again", onClick: stop } }));
      stop();
    },
    [jobFor, toast],
  );

  const forget = useCallback((key: string) => setErrors((cur) => (key in cur ? (({ [key]: _gone, ...rest }) => rest)(cur) : cur)), []);

  const state = useCallback(
    (key: string): RenderState => {
      const job = jobFor(key);
      return { job, result: job ? (results[job.id] ?? null) : null, starting: !!starting[key], adding: !!adding[key], error: errors[key] ?? null };
    },
    [jobFor, results, starting, adding, errors],
  );
  const active = useCallback((key: string) => isActive(jobFor(key)), [jobFor]);
  return { state, active, start, queue, test, cancel, forget };
}

/** Read the clips again as each of these finishes saving: the engine marks a saved clip as saved. */
export function useRefetchWhenSaved(renders: Renders, ids: string[], refetch: () => Promise<unknown>): void {
  const done = ids.flatMap((id) => {
    const job = renders.state(id).job;
    return job?.status === "done" ? [job.id] : [];
  }).join(",");
  const seen = useRef(done);
  useEffect(() => {
    if (done === seen.current) return;
    seen.current = done;
    if (done) void refetch();
  }, [done, refetch]);
}

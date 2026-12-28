import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isAborted } from "../api/client";
import type { Framing, FramingState, PeopleState } from "../api/types";
import { useEngineEvents } from "./engine";
import { UNDO_MAX } from "./songMapEdit";
import { createEchoGate } from "./selfEcho";
import { nextStamp } from "./stamp";
import { projectSteps, topOf, useStepQueue } from "./queuedSteps";
import { useAbortScope } from "./useAbortScope";
import { CLIP_FRAME, type FrameSize } from "./framing";
import { DEFAULT_FRAMING } from "./verticalWindow";
import { supersede } from "./seq";

export const FRAMING_LABEL = "Change framing";

/** One undo or redo step: `snap` is each camera the change touched with its framing before it; `at` orders it among every hook's steps (`nextStamp`: later is greater). */
export interface FramingHistoryEntry {
  label: string;
  at: number;
  snap: Record<string, Framing>;
}

export interface FramingHook {
  /** camera id -> its vertical framing for every clip; empty until the first GET answers */
  framing: Record<string, Framing>;
  /** camera id -> whether its footage has been looked through for people */
  people: Record<string, PeopleState>;
  /** the size a clip's cuts are framed for */
  frame: FrameSize;
  /** the last request failed (the framing is the one before it); cleared by the next success */
  error: ApiError | null;
  status: "loading" | "ready" | "failed";
  saving: boolean;
  /** Change a camera's mode and / or x, drawn at once; one undo step. Resolves true when the engine took it. */
  set: (cameraId: string, patch: Partial<Framing>, label?: string) => Promise<boolean>;
  /** Queue the people job for the camera's footage (the jobs list shows it); `people` reads "running" after. */
  findPeople: (cameraId: string) => Promise<boolean>;
  /** camera id -> its recordings the last findPeople found without a proxy file (no people can be found there: framed Fixed) */
  noProxy: Record<string, string[]>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  /** the order stamps (`nextStamp`) of the next undo / redo step; null when there is none. For merging with the other histories. */
  undoAt: number | null;
  redoAt: number | null;
  refetch: () => Promise<void>;
  /** drop the redo steps (a change was made elsewhere: one history, one redo line) */
  clearRedo: () => void;
}

type Stacks = { undo: FramingHistoryEntry[]; redo: FramingHistoryEntry[] };

const EMPTY: FramingState = { framing: {}, people: {} };
const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "network", String(e)));
/** the given cameras' framing in `state`; a camera not read yet (a change before the first GET answers) has the default */
const pick = (state: FramingState, now: FramingState, ids: string[]) =>
  Object.fromEntries(ids.map((id) => [id, withPicks(state.framing[id] ?? DEFAULT_FRAMING, now.framing[id])])) as Record<string, Framing>;
/** picks made since are taken back too: the engine leaves out a field that isn't sent */
const withPicks = (f: Framing, now: Framing | undefined): Framing => (now?.dj && !f.dj ? { ...f, dj: [] } : f);

/**
 * The project's vertical framing per camera and its people state: fetched on mount, on
 * `project_changed`, on reconnect and on every people job state change. Requests run one at a time.
 * A change is drawn at once and rolled back (with `error`) when the engine refuses; undo / redo keep
 * their own stacks (the screen merges them with the other histories by `undoAt` / `redoAt`) and send
 * the cameras' earlier framing back as a PATCH. With `active` false (no clip open) nothing is asked for and
 * engine events are ignored; turning it on reads the framing again.
 */
export function useFraming(projectId: string, active = true): FramingHook {
  const [state, setStateRaw] = useState<FramingState>(EMPTY);
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [pending, setPending] = useState(0);
  const [stacks, setStacksState] = useState<Stacks>({ undo: [], redo: [] });
  const [noProxy, setNoProxy] = useState<Record<string, string[]>>({});

  const stateRef = useRef<FramingState>(EMPTY);
  const stackRef = useRef(stacks);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const onRef = useRef(active);
  onRef.current = active;
  const seq = useRef(0);
  const inFlight = useRef(0);
  const staleGet = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** the changes, undos and redos not settled yet (lib/queuedSteps.ts) */
  const { queue, now: queuedNow, hold } = useStepQueue();
  const jobStates = useRef(new Map<string, string>());
  /** tells the `project_changed` our own requests cause from other changes (audit U3) */
  const [gate] = useState(() => createEchoGate());
  /** reads end with the project they were for */
  const read = useAbortScope(projectId);

  const setState = useCallback((s: FramingState) => {
    stateRef.current = s;
    setStateRaw(s);
  }, []);
  const setStacks = useCallback((s: Stacks) => {
    stackRef.current = s;
    setStacksState(s);
  }, []);

  const load = useCallback(
    (keepError: boolean): Promise<void> => {
      const mine = ++seq.current;
      const id = idRef.current;
      return Promise.resolve()
        .then(() => read(() => api.getFraming(id)))
        .then(
          (r) => {
            if (mine !== seq.current || id !== idRef.current) return;
            if (inFlight.current > 0) {
              staleGet.current = true; // a change is on its way: its answer is newer than this GET
              return;
            }
            setState(r);
            setStatus("ready");
            if (!keepError) setError(null);
          },
          (e) => {
            if (mine !== seq.current || id !== idRef.current || isAborted(e)) return;
            setStatus((s) => (s === "ready" ? s : "failed"));
            if (!keepError) setError(asApiError(e));
          },
        );
    },
    [setState, read],
  );
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setState(EMPTY);
    setError(null);
    setStatus("loading");
    setStacks({ undo: [], redo: [] });
    setNoProxy({});
    jobStates.current.clear();
    return () => {
      supersede(seq);
    };
  }, [projectId, setState, setStacks]);
  useEffect(() => {
    if (active) void refetch();
  }, [projectId, active, refetch]);

  useEngineEvents((e) => {
    if (!onRef.current) return;
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed") {
      // our own change's echo: its answer was the whole framing state
      if (e.project_id === idRef.current && !gate.isOwn()) void refetch();
    } else if (e.type === "job" && e.job.kind === "people" && e.job.project_id === idRef.current) {
      // the people state follows the jobs: refetch on each state change, not each tick
      if (jobStates.current.get(e.job.id) === e.job.status) return;
      jobStates.current.set(e.job.id, e.job.status);
      void refetch();
    }
  });

  /** Run `task` after every earlier request; a request made for another project than the current one is dropped. */
  const enqueue = useCallback(
    (task: (id: string) => Promise<boolean>): Promise<boolean> => {
      const id = idRef.current;
      inFlight.current++;
      setPending((n) => n + 1);
      const go = () => (id === idRef.current ? task(id) : Promise.resolve(false));
      const run = chain.current.then(go, go);
      chain.current = run.catch(() => undefined);
      return run.finally(() => {
        inFlight.current--;
        setPending((n) => n - 1);
        if (inFlight.current === 0 && staleGet.current) {
          staleGet.current = false;
          void load(true);
        }
      });
    },
    [load],
  );

  /** PATCH `patch` (drawn at once), inside a request's turn; `onDone(prev)` runs in that turn so the stacks are right for the next one. */
  const patchNow = useCallback(
    async (id: string, patch: Record<string, Partial<Framing>>, onDone: (prev: FramingState) => void): Promise<boolean> => {
      const prev = stateRef.current;
      const drawn = { ...prev.framing };
      for (const [cam, part] of Object.entries(patch)) drawn[cam] = { ...(drawn[cam] ?? DEFAULT_FRAMING), ...part };
      setState({ ...prev, framing: drawn });
      try {
        const r = await gate.track(() => api.patchFraming(id, patch));
        if (id !== idRef.current) return false;
        seq.current++;
        setState(r);
        setStatus("ready");
        setError(null);
        onDone(prev);
        return true;
      } catch (e) {
        if (id !== idRef.current) return false;
        setState(prev);
        const err = asApiError(e);
        setError(err);
        if (err.status === 409 || err.code === "timeout") void load(true);
        return false;
      }
    },
    [load, setState, gate],
  );

  const set = useCallback(
    (cameraId: string, patch: Partial<Framing>, label = FRAMING_LABEL) => {
      const at = nextStamp(); // a step from the moment it is made: it can be undone while it saves
      return hold({ kind: "change", label, at, scope: idRef.current }, () =>
        enqueue((id) =>
          patchNow(id, { [cameraId]: patch }, (prev) => {
            const entry: FramingHistoryEntry = { label, at, snap: pick(prev, stateRef.current, [cameraId]) };
            setStacks({ undo: [...stackRef.current.undo, entry].slice(-UNDO_MAX), redo: [] });
          }),
        ),
      );
    },
    [enqueue, patchNow, setStacks, hold],
  );

  const findPeople = useCallback(
    (cameraId: string) =>
      enqueue(async (id) => {
        try {
          const r = await api.findPeople(id, cameraId);
          if (id !== idRef.current) return false;
          setNoProxy((m) => ({ ...m, [cameraId]: r.no_proxy ?? [] }));
          setError(null);
          void load(true); // the camera now reads "running"
          return true;
        } catch (e) {
          if (id !== idRef.current) return false;
          setError(asApiError(e));
          return false;
        }
      }),
    [enqueue, load],
  );

  const step = useCallback(
    (dir: "undo" | "redo"): Promise<boolean> => {
      const from = dir;
      const to = dir === "undo" ? "redo" : "undo";
      const scope = idRef.current;
      const target = topOf(projectSteps(stackRef.current, queuedNow().filter((q) => q.scope === scope))[from]);
      if (!target) return Promise.resolve(false);
      return hold({ ...target, kind: dir, scope }, () => enqueue((id) => {
        // looked up in this request's turn: not the top when the change it was for never landed
        const entry = topOf(stackRef.current[from]);
        if (entry?.at !== target.at) return Promise.resolve(false);
        return patchNow(id, entry.snap, (prev) => {
          const s = stackRef.current;
          const moved: FramingHistoryEntry = { ...entry, snap: pick(prev, stateRef.current, Object.keys(entry.snap)) };
          setStacks({ ...s, [from]: s[from].filter((x) => x !== entry), [to]: [...s[to], moved].slice(-UNDO_MAX) } as Stacks);
        });
      }));
    },
    [enqueue, patchNow, setStacks, hold, queuedNow],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);
  const [fw, fh] = state.frame ?? CLIP_FRAME;
  const frame = useMemo<FrameSize>(() => [fw, fh], [fw, fh]); // the same one while its numbers are
  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStacks({ undo: stackRef.current.undo, redo: [] });
  }, [setStacks]);

  // counts what is still saving
  const next = useMemo(() => projectSteps(stacks, queue.filter((q) => q.scope === projectId)), [stacks, queue, projectId]);
  const topUndo = topOf(next.undo);
  const topRedo = topOf(next.redo);
  return useMemo(
    () => ({
      framing: state.framing,
      people: state.people,
      frame,
      error,
      status,
      saving: pending > 0,
      set,
      findPeople,
      noProxy,
      undo,
      redo,
      canUndo: !!topUndo,
      canRedo: !!topRedo,
      undoLabel: topUndo?.label ?? null,
      redoLabel: topRedo?.label ?? null,
      undoAt: topUndo?.at ?? null,
      redoAt: topRedo?.at ?? null,
      refetch,
      clearRedo,
    }),
    [state, frame, error, status, pending, set, findPeople, noProxy, undo, redo, topUndo, topRedo, refetch, clearRedo],
  );
}

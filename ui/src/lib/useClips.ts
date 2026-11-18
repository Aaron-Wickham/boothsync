import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { Clip, ClipCrowd, ClipOp, ClipRecord, ClipsResult } from "../api/types";
import {
  ADD_CLIP_LABEL,
  ADD_EVERY_DROP_LABEL,
  applyClipOpsOptimistic,
  FADE_OUT_LABEL,
  REMOVE_CLIP_LABEL,
  RENAME_CLIP_LABEL,
  toRecords,
} from "./clips";
import { useEngineEvents } from "./engine";
import { UNDO_MAX } from "./songMapEdit";

/** One undo or redo step: `snap` is the bank to restore, `at` is when the change was made (ms, for merging with the other histories by time). */
export interface ClipHistoryEntry {
  label: string;
  at: number;
  snap: ClipRecord[];
}

export interface ClipsHook {
  clips: Clip[];
  /** the last request failed (the clips are the ones before it); cleared by the next success */
  error: ApiError | null;
  saving: boolean;
  /** Save a drop or a range. Resolves true when the engine took it; `lastAdded` / `lastExisting` say what it did. */
  add: (op: Extract<ClipOp, { op: "add_drop" | "add_span" }>) => Promise<boolean>;
  /** blank name = the automatic name (a range clip falls back to its time range) */
  rename: (id: string, name: string | null) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  /** A clip for each visible drop without one: one undo step (none when every drop already has one). */
  addEveryDrop: () => Promise<boolean>;
  /** 0 to 4 s in steps of 0.5; drawn at once. */
  setFadeOut: (id: string, seconds: number) => Promise<boolean>;
  /** id of the clip the last add made, else null (also null after addEveryDrop: see `lastOutcome().added`) */
  lastAdded: string | null;
  /** id of the clip an add_drop found already saved (nothing was added): select it. Else null. */
  lastExisting: string | null;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  /** ms timestamps of the next undo / redo step's change; null when there is none. For merging with the other histories. */
  undoAt: number | null;
  redoAt: number | null;
  refetch: () => Promise<void>;
  /** "loading" until the first GET answers; "failed" when it failed before any clips were read */
  status: "loading" | "ready" | "failed";
  /** how the last request ended, read right after its promise resolves (state is still the old render's) */
  lastOutcome: () => { added: ClipsResult["added"]; existing: string | null; error: ApiError | null; clips: Clip[] };
  /** drop the redo steps (a change was made elsewhere: one history, one redo line) */
  clearRedo: () => void;
  /** the crowd sound every clip gets */
  crowd: ClipCrowd;
  /** Change it (drawn at once, rolled back with `error` when the engine refuses; no undo step). */
  setCrowd: (patch: Partial<ClipCrowd>) => Promise<boolean>;
}

const NO_CROWD: ClipCrowd = { camera_id: null, level: "off", custom_db: -15 };

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "network", String(e)));

/**
 * The project's clip bank: fetched on mount, on `project_changed` and on reconnect. Requests run one at
 * a time. Rename, remove and the fade out are drawn at once and rolled back (with `error`) when the engine
 * refuses; adds wait for the answer (the engine picks the span, name and id). Undo / redo keep their own stacks
 * and send a `restore` op; adding a drop that already has a clip adds nothing and is not a step.
 */
export function useClips(projectId: string): ClipsHook {
  const [clips, setClipsState] = useState<Clip[]>([]);
  const [crowd, setCrowdState] = useState<ClipCrowd>(NO_CROWD);
  const crowdRef = useRef<ClipCrowd>(NO_CROWD);
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const outcome = useRef<{ added: ClipsResult["added"]; existing: string | null; error: ApiError | null }>({ added: null, existing: null, error: null });
  const [pending, setPending] = useState(0);
  const [last, setLast] = useState<{ added: string | null; existing: string | null }>({ added: null, existing: null });
  const [stacks, setStacksState] = useState<{ undo: ClipHistoryEntry[]; redo: ClipHistoryEntry[] }>({ undo: [], redo: [] });

  const clipsRef = useRef<Clip[]>([]);
  const stackRef = useRef(stacks);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const seq = useRef(0);
  const inFlight = useRef(0);
  const staleGet = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const setClips = useCallback((c: Clip[]) => {
    clipsRef.current = c;
    setClipsState(c);
  }, []);
  const setStacks = useCallback((s: { undo: ClipHistoryEntry[]; redo: ClipHistoryEntry[] }) => {
    stackRef.current = s;
    setStacksState(s);
  }, []);

  const load = useCallback(
    (keepError: boolean): Promise<void> => {
      const mine = ++seq.current;
      const id = idRef.current;
      return Promise.resolve()
        .then(() => api.getClips(id))
        .then(
          (r) => {
            if (mine !== seq.current || id !== idRef.current) return;
            if (inFlight.current > 0) {
              staleGet.current = true; // a change is on its way: its answer is newer than this GET
              return;
            }
            setClips(r.clips);
            if (r.crowd) {
              crowdRef.current = r.crowd;
              setCrowdState(r.crowd);
            }
            setStatus("ready");
            if (!keepError) setError(null);
          },
          (e) => {
            if (mine !== seq.current || id !== idRef.current) return;
            setStatus((s) => (s === "ready" ? s : "failed"));
            if (!keepError) setError(asApiError(e));
          },
        );
    },
    [setClips],
  );
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setClips([]);
    setError(null);
    setStatus("loading");
    outcome.current = { added: null, existing: null, error: null };
    setLast({ added: null, existing: null });
    setStacks({ undo: [], redo: [] });
    void refetch();
    return () => {
      seq.current++;
    };
  }, [projectId, refetch, setClips, setStacks]);

  useEngineEvents((e) => {
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed" && e.project_id === idRef.current) void refetch();
  });

  /** One request, after every earlier one. `onDone` runs inside the request's turn so the stacks are right for the next one. */
  const mutate = useCallback(
    (ops: ClipOp[], onDone: (prev: Clip[], r: ClipsResult) => void, optimistic = true): Promise<boolean> => {
      const id = idRef.current;
      inFlight.current++;
      setPending((n) => n + 1);
      const task = async (): Promise<boolean> => {
        if (id !== idRef.current) return false;
        const prev = clipsRef.current;
        if (!ops.some((o) => o.op === "add_drop" || o.op === "add_span")) setLast({ added: null, existing: null });
        if (optimistic) setClips(applyClipOpsOptimistic(prev, ops));
        try {
          const r = await api.patchClips(id, ops);
          if (id !== idRef.current) return false;
          seq.current++;
          setClips(r.clips);
          setStatus("ready");
          setError(null);
          outcome.current = { added: r.added, existing: r.existing, error: null };
          onDone(prev, r);
          return true;
        } catch (e) {
          if (id !== idRef.current) return false;
          setClips(prev);
          const err = asApiError(e);
          outcome.current = { added: null, existing: null, error: err };
          setError(err);
          if (err.status === 409) void load(true);
          return false;
        }
      };
      const run = chain.current.then(task, task);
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
    [load, setClips],
  );

  const record = useCallback(
    (label: string, prev: Clip[]) => {
      const entry: ClipHistoryEntry = { label, at: Date.now(), snap: toRecords(prev) };
      setStacks({ undo: [...stackRef.current.undo, entry].slice(-UNDO_MAX), redo: [] });
    },
    [setStacks],
  );

  const add = useCallback(
    (op: Extract<ClipOp, { op: "add_drop" | "add_span" }>) =>
      mutate(
        [op],
        (prev, r) => {
          setLast({ added: typeof r.added === "string" ? r.added : null, existing: r.existing });
          if (r.added) record(ADD_CLIP_LABEL, prev);
        },
        false,
      ),
    [mutate, record],
  );
  const rename = useCallback(
    (cid: string, name: string | null) => mutate([{ op: "rename", id: cid, name }], (prev) => record(RENAME_CLIP_LABEL, prev)),
    [mutate, record],
  );
  const remove = useCallback(
    (cid: string) => mutate([{ op: "remove", id: cid }], (prev) => record(REMOVE_CLIP_LABEL, prev)),
    [mutate, record],
  );

  const addEveryDrop = useCallback(
    () => mutate([{ op: "add_every_drop" }], (prev, r) => {
      if (Array.isArray(r.added) && r.added.length) record(ADD_EVERY_DROP_LABEL, prev);
    }, false),
    [mutate, record],
  );
  const setFadeOut = useCallback(
    (cid: string, seconds: number) => mutate([{ op: "set_fade_out", id: cid, seconds }], (prev) => record(FADE_OUT_LABEL, prev)),
    [mutate, record],
  );

  const step = useCallback(
    (dir: "undo" | "redo"): Promise<boolean> => {
      const from = dir;
      const to = dir === "undo" ? "redo" : "undo";
      const id = idRef.current;
      // resolved in this request's turn (after earlier requests), so the entry is the top as they left it
      inFlight.current++;
      setPending((n) => n + 1);
      const task = async (): Promise<boolean> => {
        const entry = stackRef.current[from][stackRef.current[from].length - 1];
        if (!entry || id !== idRef.current) return false;
        const prev = clipsRef.current;
        setLast({ added: null, existing: null });
        try {
          const r = await api.patchClips(id, [{ op: "restore", clips: entry.snap }]);
          if (id !== idRef.current) return false;
          seq.current++;
          setClips(r.clips);
          setError(null);
          const s = stackRef.current;
          const moved: ClipHistoryEntry = { ...entry, snap: toRecords(prev) };
          setStacks({ ...s, [from]: s[from].filter((x) => x !== entry), [to]: [...s[to], moved].slice(-UNDO_MAX) } as typeof s);
          return true;
        } catch (e) {
          if (id !== idRef.current) return false;
          const err = asApiError(e);
          setError(err);
          if (err.status === 409) void load(true);
          return false;
        }
      };
      const run = chain.current.then(task, task);
      chain.current = run.catch(() => undefined);
      return run.finally(() => {
        inFlight.current--;
        setPending((n) => n - 1);
      });
    },
    [load, setClips, setStacks],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);
  const lastOutcome = useCallback(() => ({ ...outcome.current, clips: clipsRef.current }), []);
  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStacks({ undo: stackRef.current.undo, redo: [] });
  }, [setStacks]);

  const setCrowd = useCallback(async (patch: Partial<ClipCrowd>) => {
    const before = crowdRef.current;
    const next = { ...before, ...patch };
    crowdRef.current = next;
    setCrowdState(next);
    const id = idRef.current;
    try {
      const r = await api.patchClipCrowd(id, patch);
      if (id === idRef.current) {
        crowdRef.current = r;
        setCrowdState(r);
        setError(null);
      }
      return true;
    } catch (e) {
      if (id === idRef.current) {
        crowdRef.current = before;
        setCrowdState(before);
        setError(asApiError(e));
      }
      return false;
    }
  }, []);

  const topUndo = stacks.undo[stacks.undo.length - 1];
  const topRedo = stacks.redo[stacks.redo.length - 1];
  return useMemo(
    () => ({
      clips,
      error,
      saving: pending > 0,
      add,
      rename,
      remove,
      addEveryDrop,
      setFadeOut,
      lastAdded: last.added,
      lastExisting: last.existing,
      undo,
      redo,
      canUndo: !!topUndo,
      canRedo: !!topRedo,
      undoLabel: topUndo?.label ?? null,
      redoLabel: topRedo?.label ?? null,
      undoAt: topUndo?.at ?? null,
      redoAt: topRedo?.at ?? null,
      refetch,
      status,
      lastOutcome,
      clearRedo,
      crowd,
      setCrowd,
    }),
    [clips, error, status, lastOutcome, pending, add, rename, remove, addEveryDrop, setFadeOut, last, undo, redo, topUndo, topRedo, refetch, clearRedo, crowd, setCrowd],
  );
}

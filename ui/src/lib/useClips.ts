import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, CLIP_AUDIO_KEYS, isAborted, patchClipAudio } from "../api/client";
import type { Clip, ClipCrowd, ClipOp, ClipRecord, ClipsResult } from "../api/types";
import {
  ADD_CLIP_LABEL,
  ADD_EVERY_DROP_LABEL,
  applyClipOpsOptimistic,
  FADE_OUT_LABEL,
  POSTER_LABEL,
  REMOVE_CLIP_LABEL,
  REMOVE_CLIPS_LABEL,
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
  /** Delete several at once: one request, one undo step. */
  removeMany: (ids: string[]) => Promise<boolean>;
  /** A clip for each visible drop without one: one undo step (none when every drop already has one). */
  addEveryDrop: () => Promise<boolean>;
  /** 0 to 4 s in steps of 0.5; drawn at once. */
  setFadeOut: (id: string, seconds: number) => Promise<boolean>;
  /** several clips at once: one step to undo */
  setFadeOutMany: (ids: string[], seconds: number) => Promise<boolean>;
  /** the frame that is the clip's poster (master s); null = back to the app's own pick */
  setPoster: (id: string, t: number | null) => Promise<boolean>;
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
  /** the order stamps (`nextStamp`) of the next undo / redo step; null when there is none. For merging with the other histories. */
  undoAt: number | null;
  redoAt: number | null;
  refetch: () => Promise<void>;
  /** "loading" until the first GET answers; "failed" when it failed before any clips were read */
  status: "loading" | "ready" | "failed";
  /** how the last request ended, read right after its promise resolves (state is still the old render's) */
  lastOutcome: () => { added: ClipsResult["added"]; existing: string | null; error: ApiError | null; clips: Clip[]; /** the stamp of the undo step it made */ step?: number };
  /** drop the redo steps (a change was made elsewhere: one history, one redo line) */
  clearRedo: () => void;
  /** the crowd sound every clip gets */
  crowd: ClipCrowd;
  /** Change it (drawn at once, rolled back with `error` when the engine refuses; no undo step). */
  setCrowd: (patch: Partial<ClipCrowd>) => Promise<boolean>;
}

import { createEchoGate } from "./selfEcho";
import { nextStamp } from "./stamp";
import { projectSteps, topOf, useStepQueue } from "./queuedSteps";
import { useAbortScope } from "./useAbortScope";
import { supersede } from "./seq";

/** One crowd change (`onFirst`: the first of two is saved, whatever comes of the second): the camera and level to …/clips/crowd, the sound (PA, ride, loudness) to …/export/clip-audio. */
async function sendCrowd(id: string, patch: Partial<ClipCrowd>, onFirst: (r: ClipCrowd) => void): Promise<ClipCrowd> {
  const entries = Object.entries(patch);
  const sound = Object.fromEntries(entries.filter(([k]) => CLIP_AUDIO_KEYS.includes(k))) as Partial<ClipCrowd>;
  const crowd = Object.fromEntries(entries.filter(([k]) => !CLIP_AUDIO_KEYS.includes(k))) as Partial<ClipCrowd>;
  if (!Object.keys(sound).length) return api.patchClipCrowd(id, crowd);
  const first = Object.keys(crowd).length ? await api.patchClipCrowd(id, crowd) : null;
  if (first) onFirst(first);
  return { ...first, ...(await patchClipAudio(id, sound)) };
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
  const outcome = useRef<{ added: ClipsResult["added"]; existing: string | null; error: ApiError | null; step?: number }>({ added: null, existing: null, error: null });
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
  /** the changes, undos and redos not settled yet (lib/queuedSteps.ts) */
  const { queue, now: queuedNow, hold } = useStepQueue();
  /** tells the `project_changed` our own requests cause from other changes (audit U3) */
  const [gate] = useState(() => createEchoGate());
  /** reads end with the project they were for */
  const read = useAbortScope(projectId);
  /** the crowd sound as the engine last confirmed it, and the order of its requests */
  const crowdSaved = useRef<ClipCrowd>(NO_CROWD);
  const crowdSeq = useRef(0);
  const crowdChain = useRef<Promise<unknown>>(Promise.resolve());
  /** crowd requests not yet answered */
  const crowdOut = useRef(0);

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
      const crowdAsked = crowdSeq.current;
      return Promise.resolve()
        .then(() => read(() => api.getClips(id)))
        .then(
          (r) => {
            if (mine !== seq.current || id !== idRef.current) return;
            if (inFlight.current > 0) {
              staleGet.current = true; // a change is on its way: its answer is newer than this GET
              return;
            }
            setClips(r.clips);
            // a crowd change made since this was asked, or still on its way, is newer: its answer sets what is drawn
            if (r.crowd && crowdOut.current === 0 && crowdAsked === crowdSeq.current) {
              crowdSaved.current = r.crowd;
              crowdRef.current = r.crowd;
              setCrowdState(r.crowd);
            }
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
    [setClips, read],
  );
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setClips([]);
    setError(null);
    setStatus("loading");
    outcome.current = { added: null, existing: null, error: null };
    setLast({ added: null, existing: null });
    setStacks({ undo: [], redo: [] });
    gate.reset();
    void refetch();
    return () => {
      supersede(seq);
    };
  }, [projectId, refetch, setClips, setStacks, gate]);

  useEngineEvents((e) => {
    if (e.type === "reconnected") void refetch();
    // our own change's echo: its answer was the whole bank, nothing to ask for
    else if (e.type === "project_changed" && e.project_id === idRef.current && !gate.isOwn()) void refetch();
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
          const r = await gate.track(() => api.patchClips(id, ops));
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
          // a 409, or a change that ran out of time (the engine may have taken it): read the bank again
          if (err.status === 409 || err.code === "timeout") void load(true);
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
    [load, setClips, gate],
  );

  const record = useCallback(
    (label: string, prev: Clip[], at: number) => {
      const entry: ClipHistoryEntry = { label, at, snap: toRecords(prev) };
      setStacks({ undo: [...stackRef.current.undo, entry].slice(-UNDO_MAX), redo: [] });
      outcome.current.step = at;
    },
    [setStacks],
  );

  /**
   * A change, one step from the moment it is made: it can be undone while it saves. `landed` says whether it changed
   * anything (an add may find the clip there already): when it didn't, it is no step and an undo waiting for it does nothing.
   */
  const change = useCallback(
    (ops: ClipOp[], label: string, landed: (r: ClipsResult) => boolean = () => true, optimistic = true): Promise<boolean> => {
      const at = nextStamp();
      return hold({ kind: "change", label, at, scope: idRef.current }, () => mutate(ops, (prev, r) => void (landed(r) && record(label, prev, at)), optimistic));
    },
    [mutate, record, hold],
  );

  const add = useCallback(
    (op: Extract<ClipOp, { op: "add_drop" | "add_span" }>) =>
      change(
        [op],
        ADD_CLIP_LABEL,
        (r) => {
          setLast({ added: typeof r.added === "string" ? r.added : null, existing: r.existing });
          return !!r.added;
        },
        false,
      ),
    [change],
  );
  const rename = useCallback(
    (cid: string, name: string | null) => change([{ op: "rename", id: cid, name }], RENAME_CLIP_LABEL),
    [change],
  );
  const remove = useCallback(
    (cid: string) => change([{ op: "remove", id: cid }], REMOVE_CLIP_LABEL),
    [change],
  );
  const removeMany = useCallback(
    (ids: string[]) =>
      ids.length ? change(ids.map((id) => ({ op: "remove" as const, id })), ids.length === 1 ? REMOVE_CLIP_LABEL : REMOVE_CLIPS_LABEL) : Promise.resolve(true),
    [change],
  );

  const addEveryDrop = useCallback(
    () => change([{ op: "add_every_drop" }], ADD_EVERY_DROP_LABEL, (r) => Array.isArray(r.added) && r.added.length > 0, false),
    [change],
  );
  const setFadeOut = useCallback(
    (cid: string, seconds: number) => change([{ op: "set_fade_out", id: cid, seconds }], FADE_OUT_LABEL),
    [change],
  );
  const setFadeOutMany = useCallback(
    (ids: string[], seconds: number) => change(ids.map((id) => ({ op: "set_fade_out", id, seconds })), FADE_OUT_LABEL),
    [change],
  );
  const setPoster = useCallback((cid: string, t: number | null) => change([{ op: "set_poster", id: cid, t }], POSTER_LABEL), [change]);

  const step = useCallback(
    (dir: "undo" | "redo"): Promise<boolean> => {
      const from = dir;
      const to = dir === "undo" ? "redo" : "undo";
      const id = idRef.current;
      const target = topOf(projectSteps(stackRef.current, queuedNow().filter((q) => q.scope === id))[from]);
      if (!target) return Promise.resolve(false);
      inFlight.current++;
      setPending((n) => n + 1);
      const task = async (): Promise<boolean> => {
        // looked up in this request's turn: not the top when the change it was for never landed
        const entry = topOf(stackRef.current[from]);
        if (entry?.at !== target.at || id !== idRef.current) return false;
        const prev = clipsRef.current;
        setLast({ added: null, existing: null });
        try {
          const r = await gate.track(() => api.patchClips(id, [{ op: "restore", clips: entry.snap }]));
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
          if (err.status === 409 || err.code === "timeout") void load(true);
          return false;
        }
      };
      return hold({ ...target, kind: dir, scope: id }, () => {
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
      });
    },
    [load, setClips, setStacks, gate, hold, queuedNow],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);
  const lastOutcome = useCallback(() => ({ ...outcome.current, clips: clipsRef.current }), []);
  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStacks({ undo: stackRef.current.undo, redo: [] });
  }, [setStacks]);

  /**
   * The crowd sound, drawn at once. Requests go out one at a time, in the order they were made, and
   * only the newest one's answer is drawn: an older answer arriving late can't put an older setting
   * back on screen (audit U13). When the newest fails, the last setting the engine confirmed is shown.
   */
  const setCrowd = useCallback(
    (patch: Partial<ClipCrowd>): Promise<boolean> => {
      const id = idRef.current;
      const mine = ++crowdSeq.current;
      const next = { ...crowdRef.current, ...patch };
      crowdRef.current = next;
      setCrowdState(next);
      crowdOut.current++;
      const send = () => gate.track(() => sendCrowd(id, patch, (r) => {
        if (id === idRef.current) crowdSaved.current = { ...crowdSaved.current, ...r };
      }));
      const run = crowdChain.current.then(send, send);
      crowdChain.current = run.catch(() => undefined);
      return run
        .then(
          (r) => {
            if (id !== idRef.current) return true;
            crowdSaved.current = r;
            if (mine === crowdSeq.current) {
              crowdRef.current = r;
              setCrowdState(r);
              setError(null);
            }
            return true;
          },
          (e) => {
            if (id !== idRef.current) return false;
            if (mine === crowdSeq.current) {
              crowdRef.current = crowdSaved.current;
              setCrowdState(crowdSaved.current);
            }
            setError(asApiError(e));
            return false;
          },
        )
        .finally(() => void crowdOut.current--);
    },
    [gate],
  );

  // counts what is still saving
  const next = useMemo(() => projectSteps(stacks, queue.filter((q) => q.scope === projectId)), [stacks, queue, projectId]);
  const topUndo = topOf(next.undo);
  const topRedo = topOf(next.redo);
  return useMemo(
    () => ({
      clips,
      error,
      saving: pending > 0,
      add,
      rename,
      remove,
      removeMany,
      addEveryDrop,
      setFadeOut,
      setFadeOutMany,
      setPoster,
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
    [clips, error, status, lastOutcome, pending, add, rename, remove, removeMany, addEveryDrop, setFadeOut, setFadeOutMany, setPoster, last, undo, redo, topUndo, topRedo, refetch, clearRedo, crowd, setCrowd],
  );
}

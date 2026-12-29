import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, isAborted, isTimeout } from "../api/client";
import type { Exists, ExportResult, ExportSettings, ExportView } from "../api/types";
import { useEngineEvents } from "./engine";
import { UNDO_MAX } from "./songMapEdit";
import { createEchoGate } from "./selfEcho";
import { nextStamp } from "./stamp";
import { projectSteps, topOf, useStepQueue } from "./queuedSteps";
import { useAbortScope } from "./useAbortScope";
import { supersede } from "./seq";

/** One undo or redo step: `snap` is the settings to restore, `at` orders it among every hook's steps (`nextStamp`: later is greater). */
export interface ExportHistoryEntry {
  label: string;
  at: number;
  snap: ExportSettings;
}

/** `at` and label of the next undo / redo step, null when there is none. For merging with the other histories. */
export interface ExportTops {
  undoAt: number | null;
  redoAt: number | null;
  undoLabel: string | null;
  redoLabel: string | null;
}

export interface ExportHook {
  /** null until the first GET answers */
  view: ExportView | null;
  /** the last request failed (the view is the one before it); cleared by the next success */
  error: ApiError | null;
  status: "loading" | "ready" | "failed";
  saving: boolean;
  /** Change some settings. Resolves true when the engine took them (an undo step is recorded when they changed something). */
  patch: (partial: Partial<ExportSettings>) => Promise<boolean>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  canUndo: boolean;
  canRedo: boolean;
  tops: ExportTops;
  /** drop the redo steps (a change was made elsewhere: one history, one redo line) */
  clearRedo: () => void;
  refetch: () => Promise<void>;
  /** Switch matched camera colour or choose its reference (no undo step). Resolves true when the engine took it. */
  patchColour: (p: { on?: boolean; reference_id?: string | null; strength?: number }) => Promise<boolean>;
  /** Write the Premiere project, after any change still saving. Rejects with the ApiError (409 no_edit / edit_stale / file_exists / ...); reads the view again once it is written. */
  exportNow: (exists?: Exists) => Promise<ExportResult>;
}

/** A read that ran out of time is a busy Mac, not a failure: it is asked again this many times, quietly, before it is one. */
export const LOAD_TRIES = 3;

const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "network", String(e)));

export const EXPORT_LABELS: Record<Exclude<keyof ExportSettings, "last_export" | "last_video" | "last_editor">, string> = {
  lead_s: "Change the start",
  tail_s: "Change the end",
  room_camera_id: "Change the room sound",
  crowd_level: "Change the crowd sound",
  crowd_custom_db: "Change the crowd sound",
  picture_fade_s: "Change the picture fade",
  room_fade_s: "Change the room fade",
  crossfade_s: "Change the crossfade",
  crowd_remove_pa: "Change Remove the PA",
  crowd_pa_method: "Change Remove the PA",
  crowd_ride: "Change Ride the music",
  loudness: "Change the loudness",
  loudness_custom_lufs: "Change the loudness",
  graded_clips: "Change Graded clips",
  song_sequences: "Change Sequence per song",
  multicam_sequence: "Change Multicam sequence",
  posters: "Change Poster frames",
  video: "Change the video",
  folder: "Change where it saves",
  file_name: "Change the file name",
  poster_t: "Change the poster",
  description_note: "Change the description",
  fps: "Change the frame rate",
  mp3_quality: "Change the MP3 quality",
  artist: "Change the artist",
};

const KEYS = Object.keys(EXPORT_LABELS) as (keyof typeof EXPORT_LABELS)[];
/** The video is a group of settings: a new copy of the same one is no change. */
const differs = (a: unknown, b: unknown) => a !== b && JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
const labelOf = (partial: Partial<ExportSettings>, prev: ExportSettings) => {
  const changed = KEYS.filter((k) => k in partial && differs(partial[k], prev[k]));
  return changed.length === 1 ? EXPORT_LABELS[changed[0]] : "Change the export settings";
};

type Stacks = { undo: ExportHistoryEntry[]; redo: ExportHistoryEntry[] };

/**
 * The project's Premiere export: its view (settings, what they come to, whether it can run).
 * When to read it: answering `done` makes the engine rebuild the whole sequence once an export exists, so
 * the view is read on mount (for the step bar's ✓), on entering the Export step (`active` turning true),
 * and on `project_changed` / reconnect only while the step is shown or while the ✓ shows (a change may
 * have made the export out of date; off the step nothing can make it done again, that takes an export). Requests run one at a time. A change waits for the engine's answer
 * (it clamps the numbers), then the settings before it become an undo step stamped with the time of the change.
 * Undo / redo keep their own stacks and send the whole settings back.
 */
export function useExport(projectId: string, active = true): ExportHook {
  const [view, setViewState] = useState<ExportView | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [pending, setPending] = useState(0);
  const [stacks, setStacksState] = useState<Stacks>({ undo: [], redo: [] });

  const viewRef = useRef<ExportView | null>(null);
  const stackRef = useRef(stacks);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  const seq = useRef(0);
  const inFlight = useRef(0);
  const staleGet = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** the changes, undos and redos not settled yet (lib/queuedSteps.ts) */
  const { queue: steps, now: queuedNow, hold } = useStepQueue();
  /** tells the `project_changed` our own requests cause from other changes (audit U3) */
  const [gate] = useState(() => createEchoGate());
  /** reads end with the project they were for */
  const read = useAbortScope(projectId);

  const setView = useCallback((v: ExportView | null) => {
    viewRef.current = v;
    setViewState(v);
  }, []);
  const setStacks = useCallback((s: Stacks) => {
    stackRef.current = s;
    setStacksState(s);
  }, []);

  const loadRef = useRef<(keepError: boolean, left?: number) => Promise<void>>(() => Promise.resolve());
  const load = useCallback(
    (keepError: boolean, left = LOAD_TRIES): Promise<void> => {
      const mine = ++seq.current;
      const id = idRef.current;
      return Promise.resolve()
        .then(() => read(() => api.getExport(id)))
        .then(
          (r) => {
            if (mine !== seq.current || id !== idRef.current) return;
            if (inFlight.current > 0) {
              staleGet.current = true; // a change is on its way: its answer is newer than this GET
              return;
            }
            setView(r);
            setStatus("ready");
            if (!keepError) setError(null);
          },
          (e) => {
            if (mine !== seq.current || id !== idRef.current || isAborted(e)) return;
            if (isTimeout(e) && left > 1) return loadRef.current(keepError, left - 1);
            setStatus((s) => (s === "ready" ? s : "failed"));
            if (!keepError) setError(asApiError(e));
          },
        );
    },
    [setView, read],
  );
  loadRef.current = load;
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setView(null);
    setError(null);
    setStatus("loading");
    setStacks({ undo: [], redo: [] });
    gate.reset();
    void refetch();
    return () => {
      supersede(seq);
    };
  }, [projectId, refetch, setView, setStacks, gate]);

  const activeRef = useRef(active);
  activeRef.current = active;
  // entering the step: read it again (the first read is the mount's)
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) void refetch();
    wasActive.current = active;
  }, [active, refetch]);

  useEngineEvents((e) => {
    const wanted = activeRef.current || !!viewRef.current?.done || !!viewRef.current?.video_done || !!viewRef.current?.editor_done;
    // a first read that never answered (engine away at load) is retried on reconnect, step or not
    if (e.type === "reconnected" && (wanted || !viewRef.current)) void refetch();
    // our own change's echo is skipped (its answer was the whole view), on the step or off it
    else if (e.type === "project_changed" && e.project_id === idRef.current && !gate.isOwn() && wanted) void refetch();
  });

  /** One request, after every earlier one, for the project it was asked for. */
  const enqueue = useCallback(
    <T,>(run: (id: string) => Promise<T>): Promise<T> => {
      const id = idRef.current;
      inFlight.current++;
      setPending((n) => n + 1);
      const task = () => run(id);
      const p = chain.current.then(task, task);
      chain.current = p.catch(() => undefined);
      return p.finally(() => {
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
  /** A change, queued; `run` returns whether it took (false for a project left meanwhile). */
  const queue = useCallback(
    (run: (id: string) => Promise<boolean>): Promise<boolean> => enqueue((id) => (id !== idRef.current ? Promise.resolve(false) : run(id))),
    [enqueue],
  );

  const send = useCallback(
    async (id: string, body: Partial<ExportSettings>): Promise<ExportView | null> => {
      try {
        const r = await gate.track(() => api.patchExport(id, body));
        if (id !== idRef.current) return null;
        seq.current++;
        setView(r);
        setStatus("ready");
        setError(null);
        return r;
      } catch (e) {
        if (id !== idRef.current) return null;
        const err = asApiError(e);
        setError(err);
        // a 409, or a change that ran out of time (the engine may have taken it): read the view again
        if (err.status === 409 || err.code === "timeout") void load(true);
        return null;
      }
    },
    [load, setView, gate],
  );

  const patch = useCallback(
    (partial: Partial<ExportSettings>) => {
      const at = nextStamp();
      const send1 = () =>
        queue(async (id) => {
          const prev = viewRef.current?.settings;
          const r = await send(id, partial);
          if (!r) return false;
          if (prev && KEYS.some((k) => differs(r.settings[k], prev[k]))) {
            const entry: ExportHistoryEntry = { label: labelOf(partial, prev), at, snap: prev };
            setStacks({ undo: [...stackRef.current.undo, entry].slice(-UNDO_MAX), redo: [] });
          }
          return true;
        });
      // a step from the moment it is made (it can be undone while it saves), unless it asks for what is there already
      const now = viewRef.current?.settings;
      const scope = idRef.current;
      const waiting = queuedNow().some((q) => q.scope === scope);
      if (!now || (!waiting && !KEYS.some((k) => k in partial && differs(partial[k], now[k])))) return send1();
      return hold({ kind: "change", label: labelOf(partial, now), at, scope }, send1);
    },
    [queue, send, setStacks, hold, queuedNow],
  );

  const step = useCallback(
    async (dir: "undo" | "redo"): Promise<boolean> => {
      const from = dir;
      const to = dir === "undo" ? "redo" : "undo";
      const scope = idRef.current;
      const target = topOf(projectSteps(stackRef.current, queuedNow().filter((q) => q.scope === scope))[from]);
      if (!target) return false;
      return hold({ ...target, kind: dir, scope }, () =>
        queue(async (id) => {
          // looked up in this request's turn: not the top when the change it was for never landed
          const entry = topOf(stackRef.current[from]);
          if (entry?.at !== target.at) return false;
          const prev = viewRef.current?.settings;
          const r = await send(id, entry.snap);
          if (!r) return false;
          const s = stackRef.current;
          const moved: ExportHistoryEntry = prev ? { ...entry, snap: prev } : entry;
          setStacks({ ...s, [from]: s[from].filter((x) => x !== entry), [to]: [...s[to], moved].slice(-UNDO_MAX) } as Stacks);
          return true;
        }),
      );
    },
    [queue, send, setStacks, hold, queuedNow],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  // in the same queue as the changes: a change still saving lands before the export is written
  const exportNow = useCallback(async (exists: Exists = "ask"): Promise<ExportResult> => {
    const id = idRef.current;
    const r = await enqueue((pid) => api.exportPremiere(pid, exists));
    if (id === idRef.current) await load(false);
    return r;
  }, [enqueue, load]);

  const patchColour = useCallback(
    async (p: { on?: boolean; reference_id?: string | null; strength?: number }) => {
      const id = idRef.current;
      try {
        const r = await enqueue((pid) => gate.track(() => api.patchColour(pid, p)));
        if (id !== idRef.current) return false;
        supersede(seq); // a read asked before it holds the old color
        setView(r);
        setStatus("ready");
        setError(null);
        return true;
      } catch (e) {
        if (id !== idRef.current) return false;
        const err = asApiError(e);
        setError(err);
        if (err.status === 409 || err.code === "timeout") void load(true); // as `send`: the engine may have taken it
        return false;
      }
    },
    [enqueue, load, setView, gate],
  );

  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStacks({ undo: stackRef.current.undo, redo: [] });
  }, [setStacks]);

  // counts what is still saving
  const next = useMemo(() => projectSteps(stacks, steps.filter((q) => q.scope === projectId)), [stacks, steps, projectId]);
  const topUndo = topOf(next.undo);
  const topRedo = topOf(next.redo);
  const tops = useMemo<ExportTops>(
    () => ({ undoAt: topUndo?.at ?? null, redoAt: topRedo?.at ?? null, undoLabel: topUndo?.label ?? null, redoLabel: topRedo?.label ?? null }),
    [topUndo, topRedo],
  );
  return useMemo(
    () => ({ view, error, status, saving: pending > 0, patch, patchColour, undo, redo, canUndo: !!topUndo, canRedo: !!topRedo, tops, clearRedo, refetch, exportNow }),
    [view, error, status, pending, patch, patchColour, undo, redo, topUndo, topRedo, tops, clearRedo, refetch, exportNow],
  );
}

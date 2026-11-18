import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, type EditCalls } from "../api/client";
import type { EditRange, EditSettings, EditSettingsPatch, EditView, EffectSettings, EffectSettingsPatch, GenerateBody, Shot, ShotOp } from "../api/types";
import {
  applyOpsOptimistic,
  applySettingsOptimistic,
  EFFECTS_LABEL,
  GENERATE_LABEL,
  opsLabel,
  overlapping,
  REROLL_ALL_LABEL,
  rerollLabel,
  settingsLabel,
  UPDATE_LABEL,
} from "./edit";
import { useEngineEvents } from "./engine";
import { UNDO_MAX } from "./songMapEdit";

/**
 * What undo puts back: the edit's shots, settings, seed and inputs hash (sent as a `restore` op) and the
 * project's effect settings (sent as an effects patch; `restore` never touches them). The
 * hash goes back too: the engine compares it with the current inputs to say "Out of date", so undoing
 * Update edit is out of date again and undoing a settings change is not.
 */
export interface Snapshot {
  shots: Shot[];
  settings: EditSettings;
  seed: number;
  inputs_hash: string;
  effects: EffectSettings;
}

/** One undo or redo step: `snap` is the state to restore, `at` is when the change was made (ms, for merging with the song map's history by time). */
export interface HistoryEntry {
  label: string;
  at: number;
  snap: Snapshot;
}

export interface GenerateOptions {
  /** "all", or a range (widened to whole shots by the engine); omitted: generate / regenerate */
  reroll?: EditRange | "all";
  /** several ranges re-rolled one after the other, one undo step ("Re-roll all drops") */
  rerolls?: EditRange[];
  /** the undo label, when the default ("Re-roll 12 cuts") isn't the words the panel used */
  label?: string;
  /** Update edit: same seed */
  keepSeed?: boolean;
  /** a clip's edit: copy the set's current cuts over the clip's span (fresh when the set has none there) */
  copy?: boolean;
}

export interface EditHook {
  /** The last GET / answer; null before the first one. */
  view: EditView | null;
  /** The last request failed (the view is the one before it); cleared by the next success. */
  error: ApiError | null;
  /** what failed: asking for the edit ("load") or a change (generate, settings, shot ops, undo) */
  errorKind: "load" | "change" | null;
  /** the engine refused the last shot op with a plain `reason`: nothing changed, nothing to retry (not in `error`) */
  refused: ApiError | null;
  /** A request is in flight (or queued). */
  saving: boolean;
  /** Generate, re-roll or Update edit. Resolves true when the engine took it. */
  generate: (opts?: GenerateOptions) => Promise<boolean>;
  /** Send a settings patch at once (the caller debounces drags, Ruling 12); regenerates an existing edit. */
  setSettings: (patch: EditSettingsPatch, label?: string) => Promise<boolean>;
  /** Save effect settings (any kinds; `parts` replaces the list). The cut is untouched; the engine places the effects again. */
  setEffects: (patch: EffectSettingsPatch, label?: string) => Promise<boolean>;
  /**
   * Effect settings and shot ops together, one undo step (Motion's "Change them too": the patch, then
   * the cuts' `set_motion` clears). Either may be empty; undo puts both back. `onPartial` is called when
   * the settings took but the ops failed (still one undo step; the edit is fetched again).
   */
  setEffectsAndOps: (patch: EffectSettingsPatch, ops: ShotOp[], label: string, onPartial?: () => void) => Promise<boolean>;
  /** Shot ops, all or nothing, one undo step; `label` overrides the default undo label. */
  applyOps: (ops: ShotOp[], label?: string) => Promise<boolean>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  canUndo: boolean;
  canRedo: boolean;
  /** Labels of the next undo / redo step, or null. */
  undoLabel: string | null;
  redoLabel: string | null;
  /** ms timestamps of the next undo / redo step's change; null when there is none. For merging with the song map's history. */
  undoAt: number | null;
  redoAt: number | null;
  /** Time of the latest change that can be undone (= undoAt). */
  lastChangeAt: number | null;
  /** counts the undo / redo steps taken (what was done by hand before them may not hold any more) */
  restores: number;
  refetch: () => Promise<EditView | null>;
  /** drop the redo steps, every clip's too (a change was made in the song map: one history, one redo line) */
  clearRedo: () => void;
  /**
   * A clip's edit: the undo / redo tops of the other clips' edits, kept while another clip (or none) is open, so
   * the one history still reaches them. Empty for the set's edit.
   */
  parked: ParkedTops[];
  /** Undo or redo a step of a clip that is not open, through that clip's own edit routes. */
  stepParked: (clipId: string, dir: "undo" | "redo") => Promise<boolean>;
}

/** A closed clip's next undo / redo step. */
export interface ParkedTops {
  clipId: string;
  undoAt: number | null;
  redoAt: number | null;
  undoLabel: string | null;
  redoLabel: string | null;
}

type Stacks = { undo: HistoryEntry[]; redo: HistoryEntry[] };
const NO_STACKS: Stacks = { undo: [], redo: [] };

/**
 * What an undo / redo step sends from `cur` (the edit as it is now): the effects patch when they moved, then the
 * `restore` op when the cut moved (or nothing else did).
 */
function restorePlan(entry: HistoryEntry, cur: EditView) {
  const { effects, ...cut } = entry.snap;
  const op: ShotOp = { op: "restore", edit: { ...cur.edit!, ...cut } };
  const effectsMoved = !sameEffects(effects, cur.effects);
  const cutMoved = cutOf(entry.snap) !== cutOf(snapshotOf(cur));
  return { op, effects, effectsMoved, cutMoved };
}

/** `s` with `entry` taken off its `from` stack and `moved` put on the other. */
function moveEntry(s: Stacks, from: "undo" | "redo", entry: HistoryEntry, moved: HistoryEntry): Stacks {
  const to = from === "undo" ? "redo" : "undo";
  return { ...s, [from]: s[from].filter((x) => x !== entry), [to]: [...s[to], moved].slice(-UNDO_MAX) } as Stacks;
}

const snapshotOf = (v: EditView): Snapshot => {
  const e = v.edit!;
  return { shots: e.shots, settings: e.settings, seed: e.seed, inputs_hash: e.inputs_hash, effects: v.effects };
};
/** the cut part of a snapshot (effect events are placed by the engine, not restored) */
const cutOf = (s: Snapshot) => JSON.stringify([s.shots.map(({ effects: _e, ...rest }) => rest), s.settings, s.seed, s.inputs_hash]);
const sameEffects = (a: EffectSettings | undefined, b: EffectSettings | undefined) => JSON.stringify(a) === JSON.stringify(b);
const asApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError(0, "network", String(e)));

/** The set's edit calls (clipId null) or a clip's. */
function editCalls(projectId: string, clipId: string | null): EditCalls {
  if (clipId !== null) return api.clipEdit(projectId, clipId);
  return {
    getEdit: () => api.getEdit(projectId),
    generateEdit: (body) => api.generateEdit(projectId, body),
    patchEditSettings: (patch) => api.patchEditSettings(projectId, patch),
    patchShots: (ops) => api.patchShots(projectId, ops),
    patchEffects: (patch) => api.patchEffects(projectId, patch),
  };
}

/**
 * The project's generated edit, or with `clipId` that clip's own edit (the clip edit routes: the same
 * behaviour, its own history, kept per clip while another clip or none is open: `parked`, `stepParked`): fetched on mount, on
 * `project_changed`, on reconnect and on every footage-check (video) job state change. Requests run
 * one at a time. Changes are drawn optimistically and rolled back (with `error`) when the engine
 * refuses or cannot be reached; a 409 also refetches.
 *
 * `enabled` false: nothing is asked for and the view stays null (the screen's clip edit while no clip is open).
 *
 * Undo / redo keep their own stacks of snapshots (the song map has its own; the screen merges the two
 * by `undoAt` / `redoAt`). A step is sent as a `restore` op. The first generate (no edit before) has
 * nothing to restore, so it is not an undo step; settings changed with no edit are not either.
 */
export function useEdit(projectId: string, clipId: string | null = null, enabled = true): EditHook {
  const [view, setViewState] = useState<EditView | null>(null);
  const [failure, setFailure] = useState<{ error: ApiError; kind: "load" | "change" } | null>(null);
  const error = failure?.error ?? null;
  const setError = useCallback((e: ApiError | null, kind: "load" | "change" = "change") => setFailure(e ? { error: e, kind } : null), []);
  const [refused, setRefused] = useState<ApiError | null>(null);
  const [pending, setPending] = useState(0);
  const [restores, setRestores] = useState(0);
  const [stacks, setStacks] = useState<Stacks>(NO_STACKS);
  /** clip id -> its edit's stacks while it is not the open one (a clip's edit only) */
  const parkedRef = useRef(new Map<string, Stacks>());
  const [parkedVer, setParkedVer] = useState(0);
  /** the edit the current stacks belong to */
  const held = useRef<{ projectId: string; clipId: string | null }>({ projectId, clipId });

  const viewRef = useRef<EditView | null>(null);
  const stackRef = useRef(stacks);
  const idRef = useRef(projectId);
  idRef.current = projectId;
  /** which edit this is: a request made for another one than the current lands nowhere */
  const scope = clipId === null ? projectId : `${projectId}\u0000${clipId}`;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const clipRef = useRef(clipId);
  clipRef.current = clipId;
  const onRef = useRef(enabled);
  onRef.current = enabled;
  /** the calls of the current edit */
  const calls = useCallback(() => editCalls(idRef.current, clipRef.current), []);
  const seq = useRef(0);
  const inFlight = useRef(0);
  const staleGet = useRef(false);
  /** GETs not yet answered */
  const gets = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const jobStates = useRef(new Map<string, string>());

  const setView = useCallback((v: EditView | null) => {
    viewRef.current = v;
    setViewState(v);
  }, []);
  const setStack = useCallback((s: Stacks) => {
    stackRef.current = s;
    setStacks(s);
  }, []);
  const setParked = useCallback((clip: string, s: Stacks) => {
    if (s.undo.length || s.redo.length) parkedRef.current.set(clip, s);
    else parkedRef.current.delete(clip);
    setParkedVer((n) => n + 1);
  }, []);

  const load = useCallback((keepError: boolean): Promise<EditView | null> => {
    const mine = ++seq.current;
    const id = scopeRef.current;
    const c = calls();
    gets.current++;
    return Promise.resolve()
      .then(() => c.getEdit())
      .finally(() => void gets.current--)
      .then(
        (v) => {
          if (mine !== seq.current || id !== scopeRef.current) return null;
          if (inFlight.current > 0) {
            // a change is on its way: its answer is newer than this GET
            staleGet.current = true;
            return null;
          }
          setView(v);
          if (!keepError) setError(null);
          return v;
        },
        (e) => {
          if (mine !== seq.current || id !== scopeRef.current) return null;
          if (!keepError) setError(asApiError(e), "load");
          return null;
        },
      );
  }, [setView, setError, calls]);
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setView(null);
    setError(null);
    // a clip's steps are kept when it closes (back to the list, another clip, another step) and come back when it opens
    const was = held.current;
    held.current = { projectId, clipId };
    if (was.projectId !== projectId) {
      parkedRef.current.clear();
      setParkedVer((n) => n + 1);
      setStack(NO_STACKS);
    } else if (was.clipId !== clipId) {
      if (was.clipId !== null) setParked(was.clipId, stackRef.current);
      const back = clipId !== null ? parkedRef.current.get(clipId) : undefined;
      if (clipId !== null) parkedRef.current.delete(clipId);
      setParkedVer((n) => n + 1);
      setStack(back ?? NO_STACKS);
    }
    jobStates.current.clear();
    if (enabled) void refetch();
    return () => {
      seq.current++;
    };
  }, [projectId, clipId, enabled, refetch, setView, setStack, setError, setParked]);

  useEngineEvents((e) => {
    if (!onRef.current) return;
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed") {
      if (e.project_id === idRef.current) void refetch();
    } else if (e.type === "job" && e.job.kind === "video" && e.job.project_id === idRef.current) {
      // footage checks change `footage` (and the edit's picture flags): refetch on each state change, not each tick
      if (jobStates.current.get(e.job.id) === e.job.status) return;
      jobStates.current.set(e.job.id, e.job.status);
      void refetch();
    }
  });

  /** Run `task` after every earlier request has finished. */
  const enqueue = useCallback(
    <T,>(task: () => Promise<T>): Promise<T> => {
      inFlight.current++;
      setPending((n) => n + 1);
      const run = chain.current.then(task, task);
      chain.current = run.catch(() => undefined);
      return run.finally(() => {
        inFlight.current--;
        setPending((n) => n - 1);
        if (inFlight.current === 0 && staleGet.current) {
          staleGet.current = false;
          void load(true); // a GET was dropped for a newer answer: ask again, keep any reason on screen
        }
      });
    },
    [load],
  );

  interface Plan {
    call: () => Promise<EditView>;
    optimistic: ((v: EditView) => EditView) | null;
    /** runs inside the request's turn, right after the engine took it: the stacks are updated before the next request starts */
    onDone: (prev: EditView | null) => void;
    /** true when a failed `call` had already changed the engine (a multi-call step): the view must be read again */
    partial?: () => boolean;
    /** a multi-call step that failed after a first call took: still one undo step back to before it */
    recordPartial?: boolean;
    /** a half-done step is not an error here: the caller says what happened (Motion's "Change them too") */
    quietPartial?: boolean;
    /** a 400 with a plain `reason` is a refusal (shown by the control that sent it), not an error */
    refusable?: boolean;
  }

  /**
   * One request. `plan` runs when it is this request's turn (so it sees the stacks and view as the
   * earlier requests left them) and may return null to skip. `optimistic` is drawn first; the
   * engine's answer replaces it, a failure puts the previous view back. A request made for another
   * project than the current one is dropped. Resolves true when the engine took it.
   */
  const mutate = useCallback(
    (plan: () => Plan | null): Promise<boolean> => {
      const id = scopeRef.current; // the edit at call time
      return enqueue(async (): Promise<boolean> => {
        if (id !== scopeRef.current) return false;
        const p = plan();
        if (!p) return false;
        const prev = viewRef.current;
        setRefused(null);
        if (p.optimistic && prev) setView(p.optimistic(prev));
        try {
          const next = await p.call();
          if (id !== scopeRef.current) return false;
          seq.current++;
          if (gets.current > 0) staleGet.current = true; // a GET still out is older than this answer
          setView(next);
          setError(null);
          p.onDone(prev);
          return true;
        } catch (e) {
          if (id !== scopeRef.current) return false;
          setView(prev);
          const err = asApiError(e);
          if (p.refusable && err.status === 400 && err.reason) {
            setRefused(err);
            return false;
          }
          const half = !!p.partial?.();
          if (!(half && p.quietPartial)) setError(err);
          if (p.recordPartial && half) p.onDone(prev);
          if (err.status === 409 || p.partial?.()) void load(true); // the view may be stale; keep the reason on screen
          return false;
        }
      });
    },
    [enqueue, load, setView, setError],
  );

  const dropParkedRedo = useCallback(() => {
    for (const [clip, st] of parkedRef.current) if (st.redo.length) setParked(clip, { undo: st.undo, redo: [] });
  }, [setParked]);

  const record = useCallback(
    (label: string, prev: EditView | null) => {
      if (!prev?.edit) return;
      const entry: HistoryEntry = { label, at: Date.now(), snap: snapshotOf(prev) };
      setStack({ undo: [...stackRef.current.undo, entry].slice(-UNDO_MAX), redo: [] });
      dropParkedRedo(); // a fresh change ends every clip's redo line
    },
    [setStack, dropParkedRedo],
  );

  const applyOps = useCallback(
    async (ops: ShotOp[], label?: string) => {
      return mutate(() => ({
        call: () => calls().patchShots(ops),
        optimistic: (v) => applyOpsOptimistic(v, ops),
        refusable: true,
        onDone: (prev) => record(label ?? opsLabel(ops, prev?.edit?.shots ?? []), prev),
      }));
    },
    [mutate, record, calls],
  );

  const setSettings = useCallback(
    async (patch: EditSettingsPatch, label?: string) => {
      return mutate(() => ({
        call: () => calls().patchEditSettings(patch),
        optimistic: (v) => applySettingsOptimistic(v, patch),
        onDone: (prev) => record(label ?? settingsLabel(patch), prev),
      }));
    },
    [mutate, record, calls],
  );

  const setEffects = useCallback(
    async (patch: EffectSettingsPatch, label?: string) => {
      return mutate(() => ({
        call: () => calls().patchEffects(patch),
        optimistic: (v) => ({ ...v, effects: { ...v.effects, ...patch } }),
        onDone: (prev) => record(label ?? EFFECTS_LABEL, prev),
      }));
    },
    [mutate, record, calls],
  );

  const setEffectsAndOps = useCallback(
    async (patch: EffectSettingsPatch, ops: ShotOp[], label: string, onPartial?: () => void) => {
      const both = Object.keys(patch).length > 0 && ops.length > 0;
      let took = false;
      return mutate(() => ({
        // the settings first, then the cuts: a failure after the first leaves the engine changed (still one step back)
        call: async () => {
          let v: EditView | null = null;
          if (Object.keys(patch).length) {
            v = await calls().patchEffects(patch);
            took = true;
          }
          if (ops.length) {
            try {
              v = await calls().patchShots(ops);
            } catch (e) {
              if (took) onPartial?.();
              throw e;
            }
          }
          return v!;
        },
        partial: () => both && took,
        recordPartial: true,
        quietPartial: !!onPartial,
        refusable: !both,
        optimistic: (v) => applyOpsOptimistic({ ...v, effects: { ...v.effects, ...patch } }, ops),
        onDone: (prev) => record(label, prev),
      }));
    },
    [mutate, record, calls],
  );

  const generate = useCallback(
    async (opts: GenerateOptions = {}) => {
      const body: GenerateBody = {};
      if (opts.reroll) body.reroll = opts.reroll;
      if (opts.keepSeed) body.keep_seed = true;
      if (opts.copy) body.copy = true;
      const many = opts.rerolls;
      let sent = 0;
      return mutate(() => ({
        // several ranges: one request each, in order; a failure after the first leaves the engine changed
        call: many
          ? async () => {
              let v: EditView | null = null;
              for (const r of many) {
                v = await calls().generateEdit({ reroll: r });
                sent++;
              }
              return v!;
            }
          : () => calls().generateEdit(body),
        partial: () => sent > 0,
        recordPartial: !!many,
        optimistic: null,
        onDone: (prev) => {
          const shots = prev?.edit?.shots ?? [];
          const label = opts.label
            ? opts.label
            : opts.keepSeed
            ? UPDATE_LABEL
            : opts.reroll === "all"
              ? REROLL_ALL_LABEL
              : opts.reroll
                ? rerollLabel(overlapping(shots, opts.reroll.start, opts.reroll.end))
                : many
                  ? rerollLabel(many.reduce((n, r) => n + overlapping(shots, r.start, r.end), 0))
                  : GENERATE_LABEL;
          record(label, prev);
        },
      }));
    },
    [mutate, record, calls],
  );

  const step = useCallback(
    async (dir: "undo" | "redo") => {
      const from = dir;
      return mutate(() => {
        // resolved in this request's turn: the top of the stack as earlier requests left it
        const entry = stackRef.current[from][stackRef.current[from].length - 1];
        const prevView = viewRef.current;
        if (!entry || !prevView?.edit) return null;
        const { op, effects, effectsMoved, cutMoved } = restorePlan(entry, prevView);
        let engineMoved = false;
        return {
          partial: () => engineMoved,
          // effects first (the project's settings), then the cut: a step that moved only one of them sends only that
          call: async () => {
            let v: EditView | null = null;
            if (effectsMoved) {
              v = await calls().patchEffects(effects);
              engineMoved = cutMoved; // a second call follows: if it fails, the engine already holds the new effects
            }
            if (cutMoved || !effectsMoved) v = await calls().patchShots([op]);
            return v!;
          },
          optimistic: (v) => {
            const w = cutMoved || !effectsMoved ? applyOpsOptimistic(v, [op]) : v;
            return effectsMoved ? { ...w, effects } : w;
          },
          onDone: (prev) => {
            const moved: HistoryEntry = { ...entry, snap: prev?.edit ? snapshotOf(prev) : entry.snap };
            setStack(moveEntry(stackRef.current, from, entry, moved));
            setRestores((n) => n + 1);
          },
        };
      });
    },
    [mutate, setStack, calls],
  );

  /** A closed clip's step: its edit is read as it is now, then the step is sent through its own routes. */
  const stepParked = useCallback(
    (clip: string, dir: "undo" | "redo"): Promise<boolean> => {
      const pid = idRef.current;
      return enqueue(async (): Promise<boolean> => {
        const st = parkedRef.current.get(clip);
        const entry = st?.[dir][st[dir].length - 1];
        if (!entry || pid !== idRef.current || clip === clipRef.current) return false;
        const c = editCalls(pid, clip);
        try {
          const cur = await c.getEdit();
          if (!cur.edit) return false;
          const { op, effects, effectsMoved, cutMoved } = restorePlan(entry, cur);
          if (effectsMoved) await c.patchEffects(effects);
          if (cutMoved || !effectsMoved) await c.patchShots([op]);
          if (pid !== idRef.current) return false;
          const now = parkedRef.current.get(clip);
          if (now) setParked(clip, moveEntry(now, dir, entry, { ...entry, snap: snapshotOf(cur) }));
          return true;
        } catch {
          return false;
        }
      });
    },
    [enqueue, setParked],
  );
  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStack({ undo: stackRef.current.undo, redo: [] });
    dropParkedRedo();
  }, [setStack, dropParkedRedo]);
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  const topUndo = stacks.undo[stacks.undo.length - 1];
  const topRedo = stacks.redo[stacks.redo.length - 1];
  const parked = useMemo<ParkedTops[]>(
    () =>
      [...parkedRef.current].map(([clip, st]) => {
        const u = st.undo[st.undo.length - 1];
        const r = st.redo[st.redo.length - 1];
        return { clipId: clip, undoAt: u?.at ?? null, redoAt: r?.at ?? null, undoLabel: u?.label ?? null, redoLabel: r?.label ?? null };
      }),
    // parkedVer counts every change of the parked stacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parkedVer],
  );
  return useMemo(
    () => ({
      view,
      error,
      errorKind: failure?.kind ?? null,
      refused,
      saving: pending > 0,
      generate,
      setSettings,
      setEffects,
      setEffectsAndOps,
      applyOps,
      undo,
      redo,
      canUndo: !!topUndo,
      canRedo: !!topRedo,
      undoLabel: topUndo?.label ?? null,
      redoLabel: topRedo?.label ?? null,
      undoAt: topUndo?.at ?? null,
      redoAt: topRedo?.at ?? null,
      lastChangeAt: topUndo?.at ?? null,
      restores,
      refetch,
      clearRedo,
      parked,
      stepParked,
    }),
    [view, error, failure, refused, pending, generate, setSettings, setEffects, setEffectsAndOps, applyOps, undo, redo, topUndo, topRedo, restores, refetch, clearRedo, parked, stepParked],
  );
}

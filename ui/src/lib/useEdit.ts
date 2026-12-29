import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, applyShuffle as applyShuffleCall, isAborted, type EditCalls } from "../api/client";
import type { Edit, EditRange, EditSettings, EditSettingsPatch, EditView, EffectSettings, EffectSettingsPatch, GenerateBody, MotionPreset, Shot, ShotOp } from "../api/types";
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
import { createEchoGate } from "./selfEcho";
import { UNDO_MAX } from "./songMapEdit";
import { nextStamp } from "./stamp";
import { projectSteps, topOf, useStepQueue, type QueuedStep } from "./queuedSteps";
import { useAbortScope } from "./useAbortScope";
import { supersede } from "./seq";

/**
 * What undo puts back: the edit's shots, settings, seed, re-cut ranges and inputs hash (sent as a `restore` op) and the
 * project's effect settings (sent as an effects patch; `restore` never touches them). The
 * hash goes back too: the engine compares it with the current inputs to say "Out of date", so undoing
 * Update edit is out of date again and undoing a settings change is not. The re-cut ranges go back so the
 * next time the engine makes the edit again it doesn't replay a re-cut that was undone.
 */
export interface Snapshot {
  shots: Shot[];
  settings: EditSettings;
  seed: number;
  rerolls: NonNullable<Edit["rerolls"]>;
  inputs_hash: string;
  effects: EffectSettings;
}

/** One undo or redo step: `snap` is the state to restore, `at` orders it among every hook's steps (`nextStamp`, a counter: later is greater). */
export interface HistoryEntry {
  label: string;
  at: number;
  snap: Snapshot;
}

export interface GenerateOptions {
  /** "all", or a range (widened to whole shots by the engine); omitted: generate / regenerate */
  reroll?: EditRange | "all";
  /** several ranges re-cut one after the other, one undo step ("Re-cut all drops") */
  rerolls?: EditRange[];
  /** the undo label, when the default ("Re-cut 12 cuts") isn't the words the panel used */
  label?: string;
  /** Update edit: same seed */
  keepSeed?: boolean;
  /** a clip's edit: copy the set's current cuts over the clip's span (fresh when the set has none there) */
  copy?: boolean;
}

/** A change, or how to make it from the edit as it is when the request's turn comes (so none is built on a list another change has replaced). */
export type Built<T> = T | ((v: EditView) => T);
const built = <T extends object>(b: Built<T>, v: EditView | null, none: T): T => (typeof b === "function" ? (v ? b(v) : none) : b);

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
  /** Generate, re-cut or Update edit. Resolves true when the engine took it. */
  generate: (opts?: GenerateOptions) => Promise<boolean>;
  /** Send a settings patch at once (the caller debounces drags, Ruling 12); regenerates an existing edit. */
  setSettings: (patch: Built<EditSettingsPatch>, label?: string) => Promise<boolean>;
  /** Save effect settings (any kinds; `parts` replaces the list). The cut is untouched; the engine places the effects again. */
  setEffects: (patch: Built<EffectSettingsPatch>, label?: string) => Promise<boolean>;
  /**
   * Effect settings and shot ops together, one undo step (Motion's "Change them too": the patch, then
   * the cuts' `set_motion` clears). Either may be empty; undo puts both back. `onPartial` is called when
   * the settings took but the ops failed (still one undo step; the edit is fetched again).
   */
  setEffectsAndOps: (patch: Built<EffectSettingsPatch>, ops: Built<ShotOp[]>, label: string, onPartial?: () => void) => Promise<boolean>;
  /** A Motion preset for the whole set or clip, then `ops`, one undo step. `clear`: songs, section types and sections lose their own. */
  applyMotionPreset: (preset: MotionPreset, clear: boolean, ops: Built<ShotOp[]>, label: string, onPartial?: () => void) => Promise<boolean>;
  /** Shot ops, all or nothing, one undo step; `label` overrides the default undo label. */
  applyOps: (ops: ShotOp[], label?: string) => Promise<boolean>;
  /** Keep one of Shuffle's choices for [range]: the range cut again from `seed`, one undo step. */
  applyShuffle: (range: EditRange, seed: number, label: string) => Promise<boolean>;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  canUndo: boolean;
  canRedo: boolean;
  /** Labels of the next undo / redo step, or null. */
  undoLabel: string | null;
  redoLabel: string | null;
  /** the order stamps (`nextStamp`) of the next undo / redo step; null when there is none. For merging with the song map's history. */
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
  /**
   * Undo or redo a step of a clip that is not open, through that clip's own edit routes: all of it or none. "half": its
   * Motion settings went, its cuts did not, and the settings could not be put back (the step is still there to try again).
   */
  stepParked: (clipId: string, dir: "undo" | "redo") => Promise<boolean | "half">;
}

/** A closed clip's next undo / redo step. */
export interface ParkedTops {
  clipId: string;
  undoAt: number | null;
  redoAt: number | null;
  undoLabel: string | null;
  redoLabel: string | null;
}

const scopeOf = (projectId: string, clipId: string | null) => (clipId === null ? projectId : `${projectId}\u0000${clipId}`);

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
  return { shots: e.shots, settings: e.settings, seed: e.seed, rerolls: e.rerolls ?? [], inputs_hash: e.inputs_hash, effects: v.effects };
};
/** the cut part of a snapshot (effect events are placed by the engine, not restored) */
const cutOf = (s: Snapshot) => JSON.stringify([s.shots.map(({ effects: _e, ...rest }) => rest), s.settings, s.seed, s.rerolls, s.inputs_hash]);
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
    applyMotionPreset: (body) => api.applyMotionPreset(projectId, body),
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
 * A change belongs to the edit it was made in (audit U8): when another clip is opened while it is in
 * flight or queued, it is still sent through its own clip's routes and its undo step goes to that
 * clip's kept history. A request that runs out of time fails like any other (the view goes back, `error`
 * says so, the view is read again) and the next one in the queue starts (audit U6). The echo of our own
 * change (`project_changed`) is not fetched again: its answer was the whole view (audit U3).
 *
 * Undo / redo keep their own stacks of snapshots (the song map has its own; the screen merges the two
 * by `undoAt` / `redoAt`). A change is a step from the moment it is made: the tops count what is still
 * saving (`projectSteps`), so an undo pressed mid-save queues behind the change and takes that one back
 * when it lands; if the change never lands, the undo has nothing to do and no older step is touched.
 * A step is sent as a `restore` op. The first generate (no edit before) has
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
  const scope = scopeOf(projectId, clipId);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const clipRef = useRef(clipId);
  clipRef.current = clipId;
  const onRef = useRef(enabled);
  onRef.current = enabled;
  /** tells the `project_changed` our own requests cause from other changes */
  const [gate] = useState(() => createEchoGate());
  /** the calls of an edit, each change counted by the gate */
  const boundCalls = useCallback(
    (pid: string, clip: string | null): EditCalls => {
      const c = editCalls(pid, clip);
      const counted = <A extends unknown[]>(fn: (...a: A) => Promise<EditView>) => (...a: A) => gate.track(() => fn(...a));
      return { getEdit: c.getEdit, generateEdit: counted(c.generateEdit), patchEditSettings: counted(c.patchEditSettings), patchShots: counted(c.patchShots), patchEffects: counted(c.patchEffects), applyMotionPreset: counted(c.applyMotionPreset) };
    },
    [gate],
  );
  /** the calls of the current edit */
  const calls = useCallback(() => boundCalls(idRef.current, clipRef.current), [boundCalls]);
  /** the last view the engine gave for each edit (by scope): what a change sent after its clip closed starts from */
  const lastViews = useRef(new Map<string, EditView>());
  /** reads end with the edit they were for */
  const read = useAbortScope(`${scope}\u0000${enabled}`);
  const seq = useRef(0);
  const inFlight = useRef(0);
  /** changes not yet settled, per edit (scope): only those make a GET of that edit stale */
  const outFor = useRef(new Map<string, number>());
  const staleGet = useRef(false);
  /** GETs not yet answered */
  const gets = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  /** the changes, undos and redos not settled yet */
  const { queue, now: queuedNow, hold } = useStepQueue();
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
      .then(() => read(() => c.getEdit()))
      .finally(() => void gets.current--)
      .then(
        (v) => {
          if (id === scopeRef.current || lastViews.current.has(id)) lastViews.current.set(id, v);
          if (mine !== seq.current || id !== scopeRef.current) return null;
          if ((outFor.current.get(id) ?? 0) > 0) {
            // a change to this edit is on its way: its answer is newer than this GET
            staleGet.current = true;
            return null;
          }
          setView(v);
          if (!keepError) setError(null);
          return v;
        },
        (e) => {
          if (mine !== seq.current || id !== scopeRef.current || isAborted(e)) return null;
          if (!keepError) setError(asApiError(e), "load");
          return null;
        },
      );
  }, [setView, setError, calls, read]);
  const refetch = useCallback(() => load(false), [load]);

  useEffect(() => {
    setView(null);
    setError(null);
    // a clip's steps are kept when it closes (back to the list, another clip, another step) and come back when it opens
    const was = held.current;
    held.current = { projectId, clipId };
    if (was.projectId !== projectId) {
      lastViews.current.clear();
      gate.reset();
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
      supersede(seq);
    };
  }, [projectId, clipId, enabled, refetch, setView, setStack, setError, setParked, gate]);

  useEngineEvents((e) => {
    if (!onRef.current) return;
    if (e.type === "reconnected") void refetch();
    else if (e.type === "project_changed") {
      // our own change's echo: its answer was the whole view, nothing to ask for
      if (e.project_id === idRef.current && !gate.isOwn()) void refetch();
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

  /** What a request works with in its turn: the calls, view and history of the edit it was made in. */
  interface Turn {
    calls: EditCalls;
    /** the edit it was asked for: its project and clip (null: the set's) */
    pid: string;
    clip: string | null;
    /** that edit as the engine last gave it (the open view, or the last answer of a clip closed since) */
    view: EditView | null;
    stacks: () => Stacks;
    setStacks: (s: Stacks) => void;
  }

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
   * One request, for the edit that is open when it is asked for. `plan` runs when it is this request's
   * turn (so it sees the stacks and view as the earlier requests left them) and may return null to skip.
   * `optimistic` is drawn first; the engine's answer replaces it, a failure puts the previous view back.
   * Resolves true when the engine took it.
   *
   * When another clip has been opened by its turn (or while it is out), the request still goes to its
   * own clip and its undo step to that clip's kept history; only the drawing is skipped. After a move
   * to another project it is sent too, but there is no history left to keep its step in.
   */
  const mutate = useCallback(
    (plan: (t: Turn) => Plan | null, isStep = false): Promise<boolean> => {
      // the edit at call time
      const at = { scope: scopeRef.current, pid: idRef.current, clip: clipRef.current };
      const c = boundCalls(at.pid, at.clip);
      const open = () => at.scope === scopeRef.current;
      /** this edit's history: the live stacks while they are its own, its parked ones once another clip is open */
      const liveStacks = () => held.current.projectId === at.pid && held.current.clipId === at.clip;
      const kept = () => at.pid === idRef.current && at.clip !== null;
      const stacks = () => (liveStacks() ? stackRef.current : (kept() && parkedRef.current.get(at.clip!)) || NO_STACKS);
      const setStacks = (st: Stacks) => {
        if (liveStacks()) setStack(st);
        else if (kept()) setParked(at.clip!, st);
      };
      outFor.current.set(at.scope, (outFor.current.get(at.scope) ?? 0) + 1);
      const settle = () => {
        const n = (outFor.current.get(at.scope) ?? 1) - 1;
        if (n > 0) outFor.current.set(at.scope, n);
        else outFor.current.delete(at.scope);
      };
      return enqueue(async (): Promise<boolean> => {
        try {
          return await turn();
        } finally {
          settle();
        }
      });
      async function turn(): Promise<boolean> {
        const here = open();
        if (!here && at.pid !== idRef.current && isStep) return false; // an undo of a project that was left: its history is gone
        // away: start from the engine's last answer for that edit (the request before this one), or read it
        let prev = here ? viewRef.current : (lastViews.current.get(at.scope) ?? null);
        if (!here && !prev) prev = await c.getEdit().catch(() => null);
        const p = plan({ calls: c, pid: at.pid, clip: at.clip, view: prev, stacks, setStacks });
        if (!p) return false;
        if (here) {
          setRefused(null);
          if (p.optimistic && prev) setView(p.optimistic(prev));
        }
        try {
          const next = await p.call();
          lastViews.current.set(at.scope, next);
          if (at.pid !== idRef.current) return false; // another project is open: nowhere to land
          if (open()) {
            seq.current++;
            if (gets.current > 0) staleGet.current = true; // a GET still out is older than this answer
            if (here) {
              setView(next);
              setError(null);
            } else void load(true); // the clip was closed and opened again meanwhile: read what it is now
          }
          p.onDone(prev);
          return true;
        } catch (e) {
          if (at.pid !== idRef.current) return false;
          const err = asApiError(e);
          const half = !!p.partial?.();
          if (p.recordPartial && half) p.onDone(prev);
          if (!open() || !here) {
            // made in a clip that isn't the open one any more: say it wasn't saved; there is no view of it to put back
            if (!(p.refusable && err.status === 400 && err.reason)) setError(err);
            if (open()) void load(true);
            return false;
          }
          setView(prev);
          if (p.refusable && err.status === 400 && err.reason) {
            setRefused(err);
            return false;
          }
          if (!(half && p.quietPartial)) setError(err);
          // the view may be stale (a 409, a half-done step), or the engine may have taken a change that ran out of time: read it, keep the reason on screen
          if (err.status === 409 || err.code === "timeout" || half) void load(true);
          return false;
        }
      }
    },
    [enqueue, load, setView, setError, setStack, setParked, boundCalls],
  );

  const dropParkedRedo = useCallback(() => {
    for (const [clip, st] of parkedRef.current) if (st.redo.length) setParked(clip, { undo: st.undo, redo: [] });
  }, [setParked]);

  const record = useCallback(
    (t: Turn, at: number, label: string, prev: EditView | null) => {
      if (!prev?.edit) return;
      const entry: HistoryEntry = { label, at, snap: snapshotOf(prev) };
      t.setStacks({ undo: [...t.stacks().undo, entry].slice(-UNDO_MAX), redo: [] });
      dropParkedRedo(); // a fresh change ends every clip's redo line
    },
    [dropParkedRedo],
  );

  /**
   * A change that will be an undo step: stamped, and counted as the next step, from the moment it is made.
   * `labelOf` names it against the edit it changes. The first generate (nothing to go back to) is no step.
   */
  const change = useCallback(
    (labelOf: (prev: EditView | null) => string, plan: (t: Turn) => Omit<Plan, "onDone">): Promise<boolean> => {
      const at = nextStamp();
      const mine = scopeRef.current;
      const send = () => mutate((t) => ({ ...plan(t), onDone: (prev) => record(t, at, labelOf(prev), prev) }));
      if (!viewRef.current?.edit && !queuedNow().some((q) => q.scope === mine)) return send();
      return hold({ kind: "change", label: labelOf(viewRef.current), at, scope: mine }, send);
    },
    [mutate, record, hold, queuedNow],
  );

  const applyOps = useCallback(
    async (ops: ShotOp[], label?: string) => {
      return change((prev) => label ?? opsLabel(ops, prev?.edit?.shots ?? []), (t) => ({
        call: () => t.calls.patchShots(ops),
        optimistic: (v) => applyOpsOptimistic(v, ops),
        refusable: true,
      }));
    },
    [change],
  );

  const applyShuffle = useCallback(
    async (range: EditRange, seed: number, label: string) => {
      return change(() => label, (t) => ({
        call: () => gate.track(() => applyShuffleCall(t.pid, range.start, range.end, seed, t.clip)),
        optimistic: null,
      }));
    },
    [change, gate],
  );

  const setSettings = useCallback(
    async (make: Built<EditSettingsPatch>, label?: string) => {
      return change((prev) => label ?? settingsLabel(built(make, prev, {})), (t) => {
        const patch = built(make, t.view, {});
        return {
          call: () => t.calls.patchEditSettings(patch),
          optimistic: (v) => applySettingsOptimistic(v, patch),
        };
      });
    },
    [change],
  );

  const setEffects = useCallback(
    async (make: Built<EffectSettingsPatch>, label?: string) => {
      return change(() => label ?? EFFECTS_LABEL, (t) => {
        const patch = built(make, t.view, {});
        return {
          call: () => t.calls.patchEffects(patch),
          optimistic: (v) => ({ ...v, effects: { ...v.effects, ...patch } }),
        };
      });
    },
    [change],
  );

  /** Effect settings, then shot ops, as one undo step: `send` sends the settings (left out: they are patched, when there are any), `make` draws them. */
  const effectsThenOps = useCallback(
    (send: ((c: EditCalls) => Promise<EditView>) | null, make: Built<EffectSettingsPatch>, makeOps: Built<ShotOp[]>, label: string, onPartial?: () => void) => {
      let took = false;
      return change(() => label, (t) => {
        const patch = built(make, t.view, {});
        const ops = built(makeOps, t.view, []);
        // neither (another change got there first): an empty patch, so the request still has an answer
        const first = send ?? (Object.keys(patch).length || !ops.length ? (c: EditCalls) => c.patchEffects(patch) : null);
        const both = first !== null && ops.length > 0;
        return {
          // the settings first, then the cuts: a failure after the first leaves the engine changed (still one step back)
          call: async () => {
            let v: EditView | null = null;
            if (first) {
              v = await first(t.calls);
              took = true;
            }
            if (ops.length) {
              try {
                v = await t.calls.patchShots(ops);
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
        };
      });
    },
    [change],
  );
  const setEffectsAndOps = useCallback(
    async (patch: Built<EffectSettingsPatch>, ops: Built<ShotOp[]>, label: string, onPartial?: () => void) => effectsThenOps(null, patch, ops, label, onPartial),
    [effectsThenOps],
  );
  const applyMotionPreset = useCallback(
    async (preset: MotionPreset, clear: boolean, ops: Built<ShotOp[]>, label: string, onPartial?: () => void) =>
      effectsThenOps(
        (c) => c.applyMotionPreset(clear ? { preset_id: preset.id, clear_overrides: true } : { preset_id: preset.id }),
        { motion: preset.setting, ...(clear && { kinds: {}, songs: [], parts: [] }) },
        ops,
        label,
        onPartial,
      ),
    [effectsThenOps],
  );

  const generate = useCallback(
    async (opts: GenerateOptions = {}) => {
      const body: GenerateBody = {};
      if (opts.reroll) body.reroll = opts.reroll;
      if (opts.keepSeed) body.keep_seed = true;
      if (opts.copy) body.copy = true;
      const many = opts.rerolls;
      let sent = 0;
      const labelOf = (prev: EditView | null) => {
        const shots = prev?.edit?.shots ?? [];
        if (opts.label) return opts.label;
        if (opts.keepSeed) return UPDATE_LABEL;
        if (opts.reroll === "all") return REROLL_ALL_LABEL;
        if (opts.reroll) return rerollLabel(overlapping(shots, opts.reroll.start, opts.reroll.end));
        return many ? rerollLabel(many.reduce((n, r) => n + overlapping(shots, r.start, r.end), 0)) : GENERATE_LABEL;
      };
      return change(labelOf, (t) => ({
        // several ranges: one request each, in order; a failure after the first leaves the engine changed
        call: many
          ? async () => {
              let v: EditView | null = null;
              for (const r of many) {
                v = await t.calls.generateEdit({ reroll: r });
                sent++;
              }
              return v!;
            }
          : () => t.calls.generateEdit(body),
        partial: () => sent > 0,
        recordPartial: !!many,
        optimistic: null,
      }));
    },
    [change],
  );

  const step = useCallback(
    async (dir: "undo" | "redo") => {
      const from = dir;
      // the step it is for is settled now, counting what is still saving: the one the screen names
      const mine = scopeRef.current;
      const target = topOf(projectSteps(stackRef.current, queuedNow().filter((q) => q.scope === mine))[from]);
      if (!target) return false;
      return hold({ ...target, kind: dir, scope: mine }, () => mutate((t) => {
        // looked up in this request's turn. Not the top: the change it was for never landed (nothing to take back),
        // or a step above it could not be taken back (an older one must not go before it)
        const entry = topOf(t.stacks()[from]);
        const prevView = t.view;
        if (entry?.at !== target.at || !prevView?.edit) return null;
        const { op, effects, effectsMoved, cutMoved } = restorePlan(entry, prevView);
        let engineMoved = false;
        return {
          partial: () => engineMoved,
          // effects first (the project's settings), then the cut: a step that moved only one of them sends only that
          call: async () => {
            let v: EditView | null = null;
            if (effectsMoved) {
              v = await t.calls.patchEffects(effects);
              engineMoved = cutMoved; // a second call follows: if it fails, the engine already holds the new effects
            }
            if (cutMoved || !effectsMoved) v = await t.calls.patchShots([op]);
            return v!;
          },
          optimistic: (v) => {
            const w = cutMoved || !effectsMoved ? applyOpsOptimistic(v, [op]) : v;
            return effectsMoved ? { ...w, effects } : w;
          },
          onDone: (prev) => {
            const moved: HistoryEntry = { ...entry, snap: prev?.edit ? snapshotOf(prev) : entry.snap };
            t.setStacks(moveEntry(t.stacks(), from, entry, moved));
            setRestores((n) => n + 1);
          },
        };
      }, true));
    },
    [mutate, hold, queuedNow],
  );

  /** A closed clip's step: its edit is read as it is now, then the step is sent through its own routes. */
  const stepParked = useCallback(
    (clip: string, dir: "undo" | "redo"): Promise<boolean | "half"> => {
      const pid = idRef.current;
      const mine = scopeOf(pid, clip);
      const target = topOf(projectSteps(parkedRef.current.get(clip) ?? NO_STACKS, queuedNow().filter((q) => q.scope === mine))[dir]);
      if (!target) return Promise.resolve(false);
      return hold({ ...target, kind: dir, scope: mine }, () => enqueue(async (): Promise<boolean | "half"> => {
        const entry = topOf((parkedRef.current.get(clip) ?? NO_STACKS)[dir]);
        if (entry?.at !== target.at || pid !== idRef.current || clip === clipRef.current) return false;
        const c = boundCalls(pid, clip);
        try {
          const cur = await c.getEdit();
          if (!cur.edit) return false;
          const { op, effects, effectsMoved, cutMoved } = restorePlan(entry, cur);
          if (effectsMoved) await c.patchEffects(effects);
          if (cutMoved || !effectsMoved) {
            try {
              await c.patchShots([op]);
            } catch (e) {
              if (!effectsMoved) return false;
              // the settings went and the cuts did not: the settings go back too. Not after a request that ran out of
              // time: the engine may have taken the cuts after all
              if (asApiError(e).code === "timeout") return "half";
              return await c.patchEffects(cur.effects).then(() => false, () => "half" as const);
            }
          }
          if (pid !== idRef.current) return false;
          const now = parkedRef.current.get(clip);
          if (now) setParked(clip, moveEntry(now, dir, entry, { ...entry, snap: snapshotOf(cur) }));
          return true;
        } catch {
          return false;
        }
      }));
    },
    [enqueue, setParked, boundCalls, hold, queuedNow],
  );
  const clearRedo = useCallback(() => {
    if (stackRef.current.redo.length) setStack({ undo: stackRef.current.undo, redo: [] });
    dropParkedRedo();
  }, [setStack, dropParkedRedo]);
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);

  // what the screen can undo and redo counts what is still saving
  const tops = useMemo(() => projectSteps(stacks, queue.filter((q) => q.scope === scope)), [stacks, queue, scope]);
  const topUndo = topOf(tops.undo);
  const topRedo = topOf(tops.redo);
  const parked = useMemo<ParkedTops[]>(() => {
    const waiting = new Map<string, QueuedStep[]>();
    const prefix = scopeOf(projectId, "");
    for (const q of queue) {
      if (q.scope === scope || !q.scope.startsWith(prefix)) continue;
      const clip = q.scope.slice(prefix.length);
      waiting.set(clip, [...(waiting.get(clip) ?? []), q]);
    }
    return [...new Set([...parkedRef.current.keys(), ...waiting.keys()])].flatMap((clip) => {
      const st = projectSteps(parkedRef.current.get(clip) ?? NO_STACKS, waiting.get(clip) ?? []);
      const u = topOf(st.undo);
      const r = topOf(st.redo);
      return u || r ? [{ clipId: clip, undoAt: u?.at ?? null, redoAt: r?.at ?? null, undoLabel: u?.label ?? null, redoLabel: r?.label ?? null }] : [];
    });
    // parkedVer counts every change of the parked stacks
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parkedVer, queue, projectId, scope]);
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
      applyMotionPreset,
      applyOps,
      applyShuffle,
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
    [view, error, failure, refused, pending, generate, setSettings, setEffects, setEffectsAndOps, applyMotionPreset, applyOps, applyShuffle, undo, redo, topUndo, topRedo, restores, refetch, clearRedo, parked, stepParked],
  );
}

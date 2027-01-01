import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isAborted, ownChanges } from "../api/client";
import type { EventSetView, EventView, MakeSetsBody } from "../api/types";
import { useEngineEvents } from "./engine";
import { numbered, sent } from "./eventSets";
import { useAbortScope } from "./useAbortScope";

interface Step {
  label: string;
  /** the sets as they were on the other side of it */
  sets: EventSetView[];
}

/** Presses of an arrow key on one edge this close together are one step to undo (ms). */
const TOGETHER_MS = 1000;
const NO_STEPS: { undo: Step[]; redo: Step[] } = { undo: [], redo: [] };

/**
 * An event's sets: drawn at once, saved behind it. Every save sends the whole list, one request at a time, and only the
 * newest list waits; a refused one puts back what was last saved (`onError`). Undo takes back what was done here.
 */
export function useEvent(projectId: string, onError: (e: unknown) => void) {
  const [sets, setSetsState] = useState<EventSetView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [stacks, setStacks] = useState(NO_STEPS);
  const now = useRef<EventSetView[]>([]);
  const saved = useRef<EventSetView[]>([]);
  const history = useRef(NO_STEPS);
  const waiting = useRef(false);
  const saving = useRef<Promise<boolean> | null>(null);
  const seq = useRef(0);
  const together = useRef({ key: "", at: 0 });
  const read = useAbortScope(projectId);
  const say = useRef(onError);
  say.current = onError;

  const show = useCallback((s: EventSetView[]) => {
    now.current = s;
    setSetsState(s);
  }, []);
  const take = useCallback(
    (v: EventView) => {
      seq.current++; // a read still out is older than this
      saved.current = v.sets;
      if (!waiting.current) show(v.sets);
    },
    [show],
  );
  const setHistory = useCallback((h: typeof NO_STEPS) => {
    history.current = h;
    setStacks(h);
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const v = await read(() => api.getEvent(projectId));
      if (mine !== seq.current || saving.current) return;
      setFailed(false);
      take(v);
    } catch (e) {
      if (mine === seq.current && !isAborted(e)) setFailed(true);
    }
  }, [projectId, read, take]);
  useEffect(() => {
    void load();
  }, [load]);
  useEngineEvents((e) => {
    if (e.type === "reconnected") void load();
    // a set that is done, or stopped, says so in the list; its progress is the job's own
    else if (e.type === "job" && e.job.project_id === projectId && e.job.kind === "split" && e.job.status !== "running") void load();
    else if (e.type === "project_changed" && (e.project_id !== projectId || ownChanges(projectId).out === 0)) void load();
  });

  /** True once everything done here is saved, false when it was refused. */
  const save = useCallback((): Promise<boolean> => {
    waiting.current = true;
    saving.current ??= (async () => {
      try {
        while (waiting.current) {
          waiting.current = false;
          take(await api.putEventSets(projectId, now.current.map(sent)));
        }
        return true;
      } catch (e) {
        waiting.current = false;
        show(saved.current);
        setHistory(NO_STEPS);
        say.current(e);
        return false;
      } finally {
        saving.current = null;
      }
    })();
    return saving.current;
  }, [projectId, setHistory, show, take]);

  /** `key`: the same small move again, close behind, is one step with it. */
  const change = useCallback(
    (label: string, next: (sets: EventSetView[]) => EventSetView[], key = "") => {
      const before = now.current;
      const after = numbered(next(before));
      const at = performance.now();
      const joined = key !== "" && together.current.key === key && at - together.current.at < TOGETHER_MS && history.current.undo.length > 0;
      together.current = { key, at };
      setHistory({ undo: joined ? history.current.undo : [...history.current.undo, { label, sets: before }], redo: [] });
      show(after);
      void save();
    },
    [save, setHistory, show],
  );
  const step = useCallback(
    (from: "undo" | "redo") => {
      const to = from === "undo" ? "redo" : "undo";
      const top = history.current[from].at(-1);
      if (!top) return;
      together.current.key = "";
      const back = { label: top.label, sets: now.current };
      setHistory({ ...history.current, [from]: history.current[from].slice(0, -1), [to]: [...history.current[to], back] });
      show(top.sets);
      void save();
    },
    [save, setHistory, show],
  );

  /** Something the engine does with the sets, once what was changed here is saved. Rejects with the refusal. */
  const ask = useCallback(
    async (call: () => Promise<EventView>) => {
      if (saving.current && !(await saving.current)) return;
      take(await call());
      setHistory(NO_STEPS); // a set with a project can't go back to how it was before it
    },
    [setHistory, take],
  );
  const make = useCallback((body: MakeSetsBody) => ask(() => api.makeSets(projectId, body)), [ask, projectId]);
  const putBack = useCallback((id: string) => ask(() => api.putBackSet(projectId, id)), [ask, projectId]);
  const makeAgain = useCallback((id: string, body: MakeSetsBody) => ask(() => api.makeSetAgain(projectId, id, body)), [ask, projectId]);

  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);
  // `steps`: another object after everything done, taken back or made here
  return { sets, failed: failed && sets === null, reload: load, change, make, putBack, makeAgain, steps: stacks, history: { undoLabel: stacks.undo.at(-1)?.label ?? null, redoLabel: stacks.redo.at(-1)?.label ?? null, undo, redo } };
}

export type EventHook = ReturnType<typeof useEvent>;

/** The engine's refusal when it only wants an answer first. */
export function asks(e: unknown): { kind: "look"; count: number; leftOut: number } | { kind: "space"; bytes: number } | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code === "needs_look") return { kind: "look", count: Number(e.data?.count) || 1, leftOut: Number(e.data?.left_out) || 0 };
  return e.code === "needs_space" ? { kind: "space", bytes: Number(e.data?.bytes) || 0 } : null;
}

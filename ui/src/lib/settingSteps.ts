/**
 * Undo for the settings the edit screens save outside the edit itself: a camera's share of the Motion and its zoom, Match
 * colour, the look, how a camera was filmed, a mic's distance, the clips' crowd sound. Each is one small request to its own
 * route, so a step holds how to do it and how to take it back. One side of the screen's history (lib/history.ts).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { projectSteps, topOf, useStepQueue } from "./queuedSteps";
import { UNDO_MAX } from "./songMapEdit";
import { nextStamp } from "./stamp";

/** Asks the engine for one state of a setting. Resolves whether it took it (a refusal may throw instead). */
export type Ask = () => Promise<boolean>;

/** A landed change: how to take it back, how to make it again, and its name when only the answer tells it. */
export interface Landed {
  undo: Ask;
  redo: Ask;
  label?: string;
  /** Words for a toast with an Undo of its own, on a screen that shows one: something was removed. */
  said?: string;
}

interface Entry extends Landed {
  label: string;
  at: number;
}

export interface SettingSteps {
  /** A setting changed: `apply` now and for a redo, `revert` for an undo. Resolves as `apply` does, throws what it throws. */
  save: (label: string, apply: Ask, revert: Ask) => Promise<boolean>;
  /** A change whose way back is known only once it lands. null = nothing changed (or refused): no step. */
  change: (label: string, run: () => Promise<Landed | null>) => Promise<boolean>;
}

export interface SettingHistory extends SettingSteps {
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  undoLabel: string | null;
  redoLabel: string | null;
  undoAt: number | null;
  redoAt: number | null;
  clearRedo: () => void;
}

const plain: SettingSteps = {
  save: (_label, apply) => apply(),
  change: async (_label, run) => (await run()) !== null,
};

/** What an undo or redo that did not work says. */
export const couldnt = (dir: "undo" | "redo", label: string, gone: boolean) => (gone ? `Can't ${dir} “${label}”: it was removed.` : `Couldn't ${dir} “${label}”. Try again.`);

/** Outside a screen with a history the change is just made. */
export const SettingStepsContext = createContext<SettingSteps>(plain);
export const useSettingSteps = () => useContext(SettingStepsContext);

/** `onFail`: an undo or redo the engine refused. The step stays where it was, unless what it changed is `gone` (a removed
 * camera): then it is dropped, so the steps before it can still be taken back. */
export function useSettingHistory(projectId: string, onFail: (dir: "undo" | "redo", label: string, gone: boolean) => void, onSaid?: (words: string, at: number) => void): SettingHistory {
  const [stacks, setState] = useState<{ undo: Entry[]; redo: Entry[] }>({ undo: [], redo: [] });
  const ref = useRef(stacks);
  const idRef = useRef(projectId);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const fail = useRef(onFail);
  fail.current = onFail;
  const say = useRef(onSaid);
  say.current = onSaid;
  const { queue, now, hold } = useStepQueue();

  const setStacks = useCallback((s: { undo: Entry[]; redo: Entry[] }) => {
    ref.current = s;
    setState(s);
  }, []);
  useEffect(() => {
    if (idRef.current === projectId) return;
    idRef.current = projectId;
    setStacks({ undo: [], redo: [] });
  }, [projectId, setStacks]);

  /** one request after another: an undo never overtakes the change it takes back */
  const inTurn = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const r = chain.current.then(run, run);
    chain.current = r.catch(() => undefined);
    return r;
  }, []);

  const change = useCallback<SettingSteps["change"]>(
    (label, run) => {
      const at = nextStamp();
      const id = idRef.current;
      return hold({ kind: "change", label, at, scope: id }, () =>
        inTurn(async () => {
          const landed = await run();
          if (!landed) return false;
          if (id === idRef.current) setStacks({ undo: [...ref.current.undo, { label, ...landed, at }].slice(-UNDO_MAX), redo: [] });
          if (landed.said && id === idRef.current) say.current?.(landed.said, at);
          return true;
        }),
      );
    },
    [hold, inTurn, setStacks],
  );
  const save = useCallback<SettingSteps["save"]>((label, apply, revert) => change(label, async () => ((await apply()) ? { undo: revert, redo: apply } : null)), [change]);

  const step = useCallback(
    (dir: "undo" | "redo"): Promise<boolean> => {
      const id = idRef.current;
      const top = topOf(projectSteps(ref.current, now().filter((q) => q.scope === id))[dir]);
      if (!top) return Promise.resolve(false);
      return hold({ kind: dir, label: top.label, at: top.at, scope: id }, () =>
        inTurn(async () => {
          // the change it waited for was refused, or the project was left
          const entry = ref.current[dir].find((e) => e.at === top.at);
          if (!entry || id !== idRef.current) return false;
          let gone = false;
          const ok = await entry[dir]().catch((e) => {
            gone = (e as { status?: number } | null)?.status === 404;
            return false;
          });
          if (id !== idRef.current) return false;
          if (!ok) {
            if (gone) setStacks({ ...ref.current, [dir]: ref.current[dir].filter((e) => e !== entry) });
            fail.current(dir, entry.label, gone);
            return false;
          }
          const to = dir === "undo" ? "redo" : "undo";
          setStacks({ ...ref.current, [dir]: ref.current[dir].filter((e) => e !== entry), [to]: [...ref.current[to], entry] });
          return true;
        }),
      );
    },
    [hold, inTurn, now, setStacks],
  );
  const undo = useCallback(() => step("undo"), [step]);
  const redo = useCallback(() => step("redo"), [step]);
  const clearRedo = useCallback(() => {
    if (ref.current.redo.length) setStacks({ undo: ref.current.undo, redo: [] });
  }, [setStacks]);

  const next = useMemo(() => projectSteps(stacks, queue.filter((q) => q.scope === projectId)), [stacks, queue, projectId]);
  const topUndo = topOf(next.undo);
  const topRedo = topOf(next.redo);
  return useMemo(
    () => ({ save, change, undo, redo, clearRedo, undoLabel: topUndo?.label ?? null, redoLabel: topRedo?.label ?? null, undoAt: topUndo?.at ?? null, redoAt: topRedo?.at ?? null }),
    [save, change, undo, redo, clearRedo, topUndo, topRedo],
  );
}

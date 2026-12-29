import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { AnalysisData, AnalysisView, OverrideOp } from "../api/types";
import { plainDetail } from "./errors";
import { hasData, type Selection } from "./songMap";
import { applyOptimistic, PAUSED, pushStep, rejectionText, snapshot, type Edit, type Step, type UndoStack } from "./songMapEdit";
import { nextStamp } from "./stamp";

/** "" until the first edit of the session. */
/** how long a refusal stays up */
export const REJECTED_MS = 8000;

export type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved" }
  /** a 400 or a 409: reverted, with the reason */
  | { kind: "rejected"; text: string }
  /** a network failure: reverted, the queue holds until Retry or Discard */
  | { kind: "failed"; about?: string };

interface Pending {
  kind: "edit" | "undo" | "redo";
  edit?: Edit;
  /** the selection before the gesture, put back if the edit does not land */
  prevSelection: Selection | null;
  /** the gesture's place in the one undo history (`nextStamp`: later is greater) */
  at: number;
}

export interface SongMapEdits {
  /** the analysis to draw: the engine's, with queued positional edits at their targets */
  display: AnalysisData | null;
  save: SaveState;
  /** run a gesture (one PATCH, one undo step); refused while the map is read-only */
  submit: (edit: Edit) => void;
  undo: () => void;
  redo: () => void;
  /** the labels of the next undo / redo steps, or null */
  undoLabel: string | null;
  redoLabel: string | null;
  /** the order stamps of those steps (for the merged undo history), or null */
  undoAt: number | null;
  redoAt: number | null;
  /** drop the redo steps (an edit was changed: one history, one redo line) */
  clearRedo: () => void;
  /** re-send the edit that failed on the network */
  retry: () => void;
  /** leave it out, with what was queued on top of it: edits and Undo work again */
  discard: () => void;
  /** the selections queued edits will make (a new drop or boundary exists only once the engine answers) */
  pending: Selection[];
}

interface Options {
  projectId: string;
  /** the engine's current view (the confirmed state) */
  view: AnalysisView | null;
  data: AnalysisData | null;
  /** edits paused (stale, failed with a previous map, engine lost) */
  readOnly: boolean;
  /** take a PATCH response as the new view */
  accept: (v: AnalysisView) => void;
  refetch: () => void;
  announce: (text: string) => void;
  selection: Selection | null;
  setSelection: (s: Selection | null) => void;
}

/**
 * The song map's serial PATCH queue (the useNudgeQueue pattern): one gesture is one PATCH and one
 * undo step. Positional edits are drawn at their target while queued; a 400 reverts with the reason,
 * a network failure reverts and holds the queue for Retry or Discard, a 409 means the analysis went stale: the
 * queue and the undo stack are dropped. Undo / redo send a `restore` of an override snapshot.
 */
export function useSongMapEdits(o: Options): SongMapEdits {
  const [queue, setQueue] = useState<Pending[]>([]);
  const [inFlight, setInFlight] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  // why a change was refused lies over the lanes: once read, it goes (nothing is pending behind it)
  useEffect(() => {
    if (save.kind !== "rejected") return;
    const t = setTimeout(() => setSave((x) => (x === save ? { kind: "idle" } : x)), REJECTED_MS);
    return () => clearTimeout(t);
  }, [save]);
  const [stack, setStack] = useState<UndoStack>({ undo: [], redo: [] });
  const ctx = useRef(o);
  ctx.current = o;
  const stackRef = useRef(stack);
  stackRef.current = stack;
  const held = save.kind === "failed";

  // the analysis turned stale (no longer of the current master): the undo stack belongs to the old one.
  // A lost engine or a failed GET is read-only too, but passes: the stack stays.
  const stale = o.view?.current === false;
  useEffect(() => {
    if (stale) setStack({ undo: [], redo: [] });
  }, [stale]);

  useEffect(() => {
    if (inFlight || held || !queue.length) return;
    const head = queue[0];
    const c = ctx.current;
    const done = () => setQueue((q) => q.slice(1));
    if (!c.data) {
      done();
      return;
    }
    let step: Step | undefined;
    let ops: OverrideOp[];
    if (head.kind === "edit" && head.edit) ops = head.edit.ops;
    else {
      const s = stackRef.current;
      step = head.kind === "undo" ? s.undo[s.undo.length - 1] : s.redo[s.redo.length - 1];
      if (!step) {
        done();
        return;
      }
      ops = [{ op: "restore", overrides: head.kind === "undo" ? step.before : step.after }];
    }
    const before = snapshot(c.data.overrides);
    setInFlight(true);
    setSave({ kind: "saving" });
    api.patchOverrides(c.projectId, ops).then(
      (v) => {
        const cc = ctx.current;
        cc.accept(v);
        const after = hasData(v) ? snapshot(v.overrides) : {};
        if (head.kind === "edit" && head.edit) {
          const label = head.edit.label;
          setStack((s) => pushStep(s, { label, at: head.at, before, after }));
          cc.announce(head.edit.done);
        } else if (step) {
          const st = step;
          setStack((s) =>
            head.kind === "undo"
              ? { undo: s.undo.slice(0, -1), redo: [...s.redo, st] }
              : { undo: [...s.undo, st], redo: s.redo.slice(0, -1) },
          );
          cc.announce(`${head.kind === "undo" ? "Undid" : "Redid"}: ${st.label}.`);
        }
        setSave({ kind: "saved" });
        setInFlight(false);
        done();
      },
      (e) => {
        const cc = ctx.current;
        const putBack = () => {
          if (head.edit?.back) cc.setSelection(head.edit.back);
          else if (head.edit?.select) cc.setSelection(head.prevSelection);
        };
        const err = e instanceof ApiError ? e : new ApiError(0, "network", String(e));
        setInFlight(false);
        if (err.status === 409) {
          // the analysis is being redone: nothing queued can land
          setQueue([]);
          setStack({ undo: [], redo: [] });
          const text = `${head.edit?.about ? `${head.edit.about} not saved.` : "Not saved."} ${PAUSED}`;
          setSave({ kind: "rejected", text });
          cc.announce(text);
          cc.setSelection(head.prevSelection);
          cc.refetch();
          return;
        }
        if (err.status >= 400 && err.status < 500) {
          let text = head.edit && cc.data ? rejectionText(err.detail, head.edit, cc.data.grid) : `Couldn't make that change. ${plainDetail(err) ?? "Try again."}`;
          if (step) {
            // the engine won't take this step back (or forward) any more, and never will: leave it out, so the
            // next Undo reaches the step under it instead of sending the same refused one for good (audit U13)
            const st = step;
            const side = head.kind === "undo" ? "undo" : "redo";
            setStack((s) => ({ ...s, [side]: s[side].filter((x) => x !== st) }));
            text = `Couldn't ${side} "${st.label}", so that step was left out.`;
          }
          setSave({ kind: "rejected", text });
          cc.announce(text);
          putBack();
          done();
          return;
        }
        // network (or engine) failure: keep it at the head, drawn reverted, until Retry
        const about = head.edit?.about;
        setSave({ kind: "failed", about });
        cc.announce(about ? `${about} not saved.` : "Not saved.");
        putBack();
      },
    );
  }, [queue, inFlight, held]);

  const heldRef = useRef(held);
  heldRef.current = held;
  /** refuse while paused, or while a failed save waits for Retry (a new edit would build on a reverted view) */
  const refused = (c: Options) => {
    if (c.readOnly || !c.data) c.announce(PAUSED);
    else if (heldRef.current) c.announce("Not saved. Try again or discard it.");
    else return false;
    return true;
  };

  const submit = useCallback((edit: Edit) => {
    const c = ctx.current;
    if (refused(c)) return;
    const prevSelection = c.selection;
    if (edit.select) c.setSelection(edit.select);
    setQueue((q) => [...q, { kind: "edit", edit, prevSelection, at: nextStamp() }]);
  }, []);

  const history = useCallback((kind: "undo" | "redo") => {
    const c = ctx.current;
    if (refused(c)) return;
    setQueue((q) => [...q, { kind, prevSelection: c.selection, at: nextStamp() }]);
  }, []);
  const undo = useCallback(() => history("undo"), [history]);
  const redo = useCallback(() => history("redo"), [history]);
  const clearRedo = useCallback(() => setStack((s) => (s.redo.length ? { ...s, redo: [] } : s)), []);
  const retry = useCallback(() => setSave((s) => (s.kind === "failed" ? { kind: "saving" } : s)), []);

  const discard = useCallback(() => {
    if (!heldRef.current) return;
    setQueue([]);
    setSave({ kind: "idle" });
    ctx.current.announce("Change discarded.");
    ctx.current.refetch(); // one that ran out of time may have landed after all
  }, []);

  const display = useMemo(() => {
    if (!o.data) return null;
    if (held) return o.data;
    const list = queue.flatMap((p) => (p.kind === "edit" && p.edit?.optimistic ? [p.edit.optimistic] : []));
    return applyOptimistic(o.data, list);
  }, [o.data, queue, held]);

  // the labels after everything queued (the in-flight edit included) has landed: what clicking would undo
  const undoSteps = stack.undo.map((x) => ({ label: x.label, at: x.at }));
  const redoSteps = stack.redo.map((x) => ({ label: x.label, at: x.at }));
  for (const p of queue) {
    if (p.kind === "edit" && p.edit) {
      undoSteps.push({ label: p.edit.label, at: p.at });
      redoSteps.length = 0;
    } else if (p.kind === "undo" && undoSteps.length) redoSteps.push(undoSteps.pop()!);
    else if (p.kind === "redo" && redoSteps.length) undoSteps.push(redoSteps.pop()!);
  }
  const topUndo = undoSteps[undoSteps.length - 1];
  const topRedo = redoSteps[redoSteps.length - 1];
  const undoLabel = topUndo?.label ?? null;
  const redoLabel = topRedo?.label ?? null;
  const pending = useMemo(() => queue.flatMap((p) => (p.kind === "edit" && p.edit?.select ? [p.edit.select] : [])), [queue]);
  const shownSave: SaveState = queue.length && !held ? { kind: "saving" } : save;

  return { display, save: shownSave, submit, undo, redo, undoLabel, redoLabel, undoAt: topUndo?.at ?? null, redoAt: topRedo?.at ?? null, clearRedo, retry, discard, pending };
}

/**
 * Undo on Sync: moving a camera or room sound against the music. ⌘Z and ⇧⌘Z, and the menu bar's Undo and Redo, work
 * while Sync is open. A step holds where the recording was and where it went, so a move that was never saved has nothing
 * to take back, and a step ends when the recording is synced again or its start is set by hand (another fit).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../api/types";
import { topLayerOpen } from "../ui/layers";
import { useMenuHandler, useMenuState } from "./appMenu";
import { soundRows } from "./roomSound";
import { controlKeeps, isTyping } from "./shortcuts";
import { UNDO_MAX } from "./songMapEdit";
import { pointKey } from "./syncReview";
import type { NudgeQueues } from "./useNudgeQueue";

interface Move {
  rec: string;
  /** the fit it was made on */
  fit: string;
  from: number;
  to: number;
  at: number;
}

/** Moves of one recording this close together, the same way (a held key), are one step. */
const RUN_MS = 500;
const EPS = 5e-7;

export interface NudgeHistory {
  /** Move a recording, as a step that can be taken back. */
  nudge: (recId: string, delta: number) => void;
  /** read out after an undo or redo */
  said: string;
}

/** `can`: the recording can be moved now. `onStep`: one was moved back or forward, so show it. */
export function useNudgeHistory(project: Project, queues: NudgeQueues, can: (recId: string) => boolean, onStep: (recId: string) => void): NudgeHistory {
  const [stacks, setStacks] = useState<{ undo: Move[]; redo: Move[] }>({ undo: [], redo: [] });
  const [said, setSaid] = useState("");
  const names = useMemo(() => new Map(soundRows(project).flatMap((c) => c.recordings.map((r) => [r.id, c.label] as const))), [project]);
  const fits = (m: Move) => names.has(m.rec) && pointKey(queues.display(m.rec)) === m.fit;
  const undo = stacks.undo.filter(fits);
  const redo = stacks.redo.filter(fits);
  const label = (m: Move | undefined) => (m ? `Move ${names.get(m.rec)}` : null);
  const undoLabel = label(undo.at(-1));
  const redoLabel = label(redo.at(-1));
  const live = useRef({ queues, can, onStep, undo, redo, undoLabel, redoLabel });
  live.current = { queues, can, onStep, undo, redo, undoLabel, redoLabel };

  const nudge = useCallback((rec: string, delta: number) => {
    const { queues: q, undo: past } = live.current;
    const now = q.display(rec);
    if (!now) return;
    const move: Move = { rec, fit: pointKey(now), from: now.nudge_s, to: now.nudge_s + delta, at: Date.now() };
    const last = past.at(-1);
    const run = last && last.rec === rec && move.at - last.at < RUN_MS && Math.abs(last.to - move.from) < EPS && Math.sign(last.to - last.from) === Math.sign(delta);
    setStacks({ undo: run ? [...past.slice(0, -1), { ...last, to: move.to, at: move.at }] : [...past, move].slice(-UNDO_MAX), redo: [] });
    q.nudge(rec, delta);
  }, []);

  /** False when there is nothing to take back, or its recording can't be moved now. */
  const step = useCallback((dir: "undo" | "redo"): boolean => {
    const k = live.current;
    const m = k[dir].at(-1);
    const now = m && k.queues.display(m.rec);
    if (!m || !now || !k.can(m.rec)) return false;
    const rest = k[dir].slice(0, -1);
    const delta = (dir === "undo" ? m.from : m.to) - now.nudge_s;
    // it was never saved: taking it back is leaving it out
    const lost = dir === "undo" && !!k.queues.state(m.rec)?.error && Math.abs(delta) < EPS;
    const moved = { ...m, at: 0 }; // a move after an undo starts its own step
    if (lost) {
      k.queues.dismiss(m.rec);
      setStacks({ undo: rest, redo: k.redo });
    } else {
      setStacks(dir === "undo" ? { undo: rest, redo: [...k.redo, moved] } : { undo: [...k.undo, moved], redo: rest });
      if (Math.abs(delta) >= EPS) k.queues.nudge(m.rec, delta);
    }
    k.onStep(m.rec);
    setSaid(`${dir === "undo" ? "Undid" : "Redid"}: ${dir === "undo" ? k.undoLabel : k.redoLabel}.`);
    return true;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.code !== "KeyZ" || topLayerOpen() || controlKeeps(e)) return;
      if (step(e.shiftKey ? "redo" : "undo")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);
  useMenuState("sync", { undoLabel, redoLabel });
  // a text field's own while one is being typed in
  const menu = (dir: "undo" | "redo") => () => (isTyping(document.activeElement) ? void document.execCommand(dir) : void step(dir));
  useMenuHandler("edit.undo", menu("undo"));
  useMenuHandler("edit.redo", menu("redo"));

  return { nudge, said };
}

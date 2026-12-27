/**
 * The Colour panel's changes: one level's grade and look (the whole set's or a camera's). Moving a control draws it at once
 * on the picture (lib/grading Drafts); letting go saves it, as one step of the undo history.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { colourApi } from "../api/client";
import type { ColourLook, ColourSettings, Grade, OneColour } from "../api/types";
import { useToast } from "../ui/Toast";
import { runOrGone, type ColourHook } from "./colour";
import { Drafts, NEW_GRADE, sameGrade, shownNow } from "./grading";
import { liveColours, loadCube } from "./liveColour";
import { useSettingSteps } from "./settingSteps";

export interface Grading {
  /** the camera being graded; null: the whole set */
  camera: string | null;
  grade: Grade;
  look: ColourLook;
  /** the look is this level's own (a camera with none shows the set's) */
  ownLook: boolean;
  /** a control is being moved: draw it, save nothing */
  drag: (next: Grade) => void;
  save: (label: string, next: Grade) => void;
  /** what is being graded at this moment, for an answer that comes later than the render that asked */
  now: () => { camera: string | null; grade: Grade };
  dragLook: (look: ColourLook) => void;
  /** null: a camera follows the set's look again */
  saveLook: (label: string, look: ColourLook | null) => void;
}

const FAILED = "Couldn't save the colour. Try again.";
/** two frames: the new colour is on the picture before the one being tried goes */
const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** `camera`: null = the whole set. `only`: the one colour of a grade to show alone, saved or not (null: the whole picture). */
export function useGrading(projectId: string, colour: ColourHook, camera: string | null, only: ((grade: Grade) => OneColour | null) | null): Grading {
  const toast = useToast();
  const steps = useSettingSteps();
  const { view, run } = colour;
  // the camera a drag began on: a cut to another one meanwhile must not take the change with it
  const [held, setHeld] = useState<{ camera: string | null } | null>(null);
  // let go but not back from the engine yet: shown as if saved, so nothing jumps back
  const [grade1, setGrade1] = useState<{ camera: string | null; grade: Grade } | null>(null);
  const [look1, setLook1] = useState<{ camera: string | null; look: ColourLook | null } | null>(null);
  const drafts = useMemo(() => new Drafts(projectId), [projectId]);
  useEffect(() => () => drafts.clear(), [drafts]);

  const target = held ? held.camera : camera;
  const g = view?.grade;
  const saved = (target === null ? g?.all : g?.cameras[target]) ?? NEW_GRADE;
  const grade = grade1 && grade1.camera === target ? grade1.grade : saved;
  const own = look1 && look1.camera === target ? look1.look : target === null ? view?.look : g?.looks[target];
  const look = own || view?.look || { name: "natural" as const, strength: 100 };

  const live = useRef({ target, grade, look, own, only, moving: false, saving: 0 });
  live.current = { ...live.current, target, grade, look, own, only };

  const ask = useCallback((next: Partial<{ grade: Grade; look: ColourLook }>) => {
    const { target: at, grade: now, only: one } = live.current;
    const shown = next.grade ?? now;
    drafts.ask({ camera_id: at, grade: shown, only: one?.(shown) ?? null, look: next.look });
  }, [drafts]);
  const hold = useCallback(() => {
    live.current.moving = true;
    setHeld((h) => h ?? { camera: live.current.target });
  }, []);
  /** Nothing is being moved: the pictures show what is saved, or the one colour alone. */
  const settle = useCallback(() => {
    if (live.current.moving || live.current.saving) return;
    if (live.current.only?.(live.current.grade)) ask({});
    else drafts.clear();
  }, [ask, drafts]);
  const letGo = useCallback(() => {
    live.current.moving = false;
    setHeld(null);
  }, []);

  /** a request that answers the view, with its colour on the picture before it counts as done */
  const send = useCallback(
    (change: (id: string) => Promise<ColourSettings>) => async () => {
      let is: ColourSettings | null = null;
      if (!(await runOrGone(run)(async (id) => (is = await change(id))))) return false;
      const on = shownNow();
      const url = on && liveColours(projectId, is, true)[on.rec]?.[on.of];
      if (url) await loadCube(url).catch(() => undefined);
      await drawn();
      return true;
    },
    [run, projectId],
  );
  const record = useCallback(
    async (label: string, apply: () => Promise<boolean>, revert: () => Promise<boolean>) => {
      live.current.saving++;
      const ok = await steps.save(label, apply, revert).catch(() => false);
      live.current.saving--;
      if (!ok) toast(FAILED);
      settle();
    },
    [steps, toast, settle],
  );

  const save = useCallback(
    (label: string, next: Grade) => {
      const { target: at, grade: was } = live.current;
      letGo();
      if (sameGrade(next, was)) return settle();
      ask({ grade: next });
      const mine = { camera: at, grade: next };
      setGrade1(mine);
      live.current.grade = next; // a second change before this one is drawn starts from it
      void record(label, send((id) => colourApi.setGrade(id, at, next)), send((id) => colourApi.setGrade(id, at, was))).finally(() => setGrade1((x) => (x === mine ? null : x)));
    },
    [ask, letGo, settle, record, send],
  );
  const saveLook = useCallback(
    (label: string, next: ColourLook | null) => {
      const { target: at, own: was, look: shown } = live.current;
      letGo();
      if (sameGrade(next, was ?? null)) return settle();
      if (next) ask({ look: next });
      const mine = { camera: at, look: next };
      setLook1(mine);
      live.current.own = next; // as for a grade
      if (next) live.current.look = next;
      const to = (l: ColourLook | null) => send((id) => (at === null ? colourApi.setLook(id, l ?? shown) : l ? colourApi.setLook(id, { ...l, camera_id: at }) : colourApi.followLook(id, at)));
      void record(label, to(next), to(was ?? null)).finally(() => setLook1((x) => (x === mine ? null : x)));
    },
    [ask, letGo, settle, record, send],
  );
  const drag = useCallback((next: Grade) => (hold(), ask({ grade: next })), [hold, ask]);
  const dragLook = useCallback((next: ColourLook) => (hold(), ask({ look: next })), [hold, ask]);

  // a drag that ends where it began saves nothing: the hold still has to go
  useEffect(() => {
    if (!held) return;
    let t = 0;
    const end = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => (letGo(), settle()), 600);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("keyup", end);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("keyup", end);
    };
  }, [held, letGo, settle]);
  // the one colour alone: drawn again when it changes, or another recording comes on screen
  const one = only?.(grade);
  const alone = one ? JSON.stringify(one) : null;
  const under = alone ? view : null; // or when what is under it does: an undo, the match, another window
  useEffect(() => {
    settle();
    if (!alone) return;
    let was = shownNow()?.rec;
    const t = window.setInterval(() => {
      const rec = shownNow()?.rec;
      if (rec !== was) settle();
      was = rec;
    }, 150);
    return () => window.clearInterval(t);
  }, [alone, under, settle]);

  const now = useCallback(() => ({ camera: live.current.target, grade: live.current.grade }), []);

  return { now, camera: target, grade, look, ownLook: target === null || !!own, drag, save, dragLook, saveLook };
}

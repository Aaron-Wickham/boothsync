/**
 * The Colour panel's changes: one level's grade and look (lib/colourLevel). Moving a control draws it at once
 * on the picture (lib/grading Drafts); letting go saves it, as one step of the undo history.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { colourApi } from "../api/client";
import type { ColourLevel, ColourLook, ColourSettings, Grade, OneColour, Shot } from "../api/types";
import { useToast } from "../ui/Toast";
import { runOrGone, type ColourHook } from "./colour";
import { levelOf, lookAround, savedOf, SET, targetKey, type Target } from "./colourLevel";
import { movedArea, placeOf, plainArea } from "./areas";
import { Drafts, NEW_GRADE, sameGrade, shownNow } from "./grading";
import { colourAt, liveColours, loadCube, placeColours } from "./liveColour";
import { useSettingSteps } from "./settingSteps";

/** Where the picture is, for a colour that is not the same all the way through. */
export interface Ground {
  now: () => number;
  shots: Shot[];
  /** the cut (or the section, without cuts) at a time */
  bounds: (t: number) => [number, number] | null;
}

export interface Grading {
  /** what is being graded: during a drag, what it began on */
  target: Target;
  /** a control is being moved */
  held: boolean;
  grade: Grade;
  look: ColourLook;
  /** the look is this level's own (one with none shows the look around it) */
  ownLook: boolean;
  /** a control is being moved: draw it, save nothing */
  drag: (next: Grade) => void;
  save: (label: string, next: Grade) => void;
  /** a cut's colour changes on the way to its end, or (null) no longer */
  setEnd: (label: string, next: Grade | null, was: Grade | null) => Promise<void>;
  /** what is being graded at this moment, for an answer that comes later than the render that asked */
  now: () => { key: string; level: ColourLevel & { t?: number }; grade: Grade };
  dragLook: (look: ColourLook) => void;
  /** null: the level has the look around it again */
  saveLook: (label: string, look: ColourLook | null) => void;
}

const FAILED = "Couldn't save the colour. Try again.";
/** two frames: the new colour is on the picture before the one being tried goes */
const drawn = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** `on`: null where there is nothing to grade (no cut there). `ground`: needed for a section or a cut. `only`: the one colour of a grade to show alone, saved or not (null: the whole picture). */
export function useGrading(projectId: string, colour: ColourHook, on: Target | null, only: ((grade: Grade) => OneColour | null) | null, ground: Ground | null = null): Grading {
  const toast = useToast();
  const steps = useSettingSteps();
  const { view, run } = colour;
  // what a drag began on: a cut to something else meanwhile must not take the change with it
  const [held, setHeld] = useState<Target | null>(null);
  // let go but not back from the engine yet: shown as if saved, so nothing jumps back
  const [grade1, setGrade1] = useState<{ key: string; grade: Grade } | null>(null);
  const [look1, setLook1] = useState<{ key: string; look: ColourLook | null } | null>(null);
  const drafts = useMemo(() => new Drafts(projectId), [projectId]);
  useEffect(() => () => drafts.clear(), [drafts]);

  const target = held ?? on ?? SET;
  const nothing = !held && !on; // shows nothing and saves nothing, and never touches the whole set
  const key = targetKey(target);
  const saved: ReturnType<typeof savedOf> = nothing ? { grade: NEW_GRADE, look: null } : savedOf(view, target);
  const grade = grade1 && grade1.key === key ? grade1.grade : saved.grade;
  const own = look1 && look1.key === key ? look1.look : saved.look;
  const look = own || lookAround(view, target);
  // the picture depends on where it is only once a section, a stretch of light or a cut has something of its own
  const finer = target.kind === "section" || target.kind === "cut" || !!(view?.grade?.sections?.length || view?.grade?.cuts?.length || view?.grade?.lights?.length);

  const asked = useRef<Partial<{ grade: Grade; look: ColourLook }>>({});
  const live = useRef({ nothing, target, grade, look, own, only, back: saved.back, finer, ground, moving: false, saving: 0 });
  live.current = { ...live.current, nothing, target, grade, look, own, only, back: saved.back, finer, ground };

  const ask = useCallback((next: Partial<{ grade: Grade; look: ColourLook }>) => {
    const { target: at, grade: now, only: one, finer: where, ground: g } = live.current;
    const shown = next.grade ?? now;
    const t = where && g ? g.now() : undefined;
    asked.current = next;
    drafts.ask({ ...levelOf(at), t, grade: shown, only: one?.(shown) ?? null, look: next.look }, t === undefined ? null : g!.bounds(t));
  }, [drafts]);
  const hold = useCallback(() => {
    live.current.moving = true;
    setHeld((h) => h ?? live.current.target);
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
      const g = live.current.ground;
      const all = liveColours(projectId, is, true);
      const at = on && colourAt((g ? placeColours(all, g.shots) : all)[on.rec], g?.now() ?? 0);
      const urls = on && at ? [at[on.of], at.to?.[on.of]].filter((u): u is string => !!u) : [];
      await Promise.all(urls.map((u) => loadCube(u).catch(() => undefined)));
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
      if (live.current.nothing) return;
      const { target: at, grade: was, back } = live.current;
      const level = levelOf(at);
      letGo();
      if (sameGrade(next, was)) return settle();
      ask({ grade: next });
      const mine = { key: targetKey(at), grade: next };
      setGrade1(mine);
      live.current.grade = next; // a second change before this one is drawn starts from it
      void record(label, send((id) => colourApi.setGrade(id, level, next)), send((id) => colourApi.setGrade(id, level, was, back))).finally(() => setGrade1((x) => (x === mine ? null : x)));
    },
    [ask, letGo, settle, record, send],
  );
  const setEnd = useCallback(
    async (label: string, next: Grade | null, was: Grade | null) => {
      const { nothing: none, target: at, back } = live.current;
      if (none || at.kind !== "cut") return;
      const level = { ...levelOf(at), end: true as const };
      letGo();
      await record(label, send((id) => colourApi.setGrade(id, level, next)), send((id) => colourApi.setGrade(id, level, was, back)));
    },
    [letGo, record, send],
  );
  const saveLook = useCallback(
    (label: string, next: ColourLook | null) => {
      if (live.current.nothing) return;
      const { target: at, own: was, look: shown, back } = live.current;
      const level = levelOf(at);
      letGo();
      if (sameGrade(next, was ?? null)) return settle();
      if (next) ask({ look: next });
      const mine = { key: targetKey(at), look: next };
      setLook1(mine);
      live.current.own = next; // as for a grade
      if (next) live.current.look = next;
      const to = (l: ColourLook | null, lock?: boolean) =>
        send((id) => (at.kind === "set" ? colourApi.setLook(id, l ?? shown) : l ? colourApi.setLook(id, { ...l, ...level, ...(lock !== undefined && { locked: lock }) }) : colourApi.followLook(id, level, lock)));
      void record(label, to(next), to(was ?? null, back?.locked)).finally(() => setLook1((x) => (x === mine ? null : x)));
    },
    [ask, letGo, settle, record, send],
  );
  /** the grade the picture has now, while one is being moved */
  const tried = useRef<Grade | null>(null);
  const drag = useCallback((next: Grade) => {
    if (live.current.nothing) return;
    const { grade: now, finer: where, ground: g, moving } = live.current;
    const from = (moving && tried.current) || now;
    hold();
    tried.current = next;
    // an area going somewhere else needs no new table; one with no light yet isn't in the picture's
    const area = movedArea(from, next);
    if (area && !plainArea(area[0]) && drafts.move(placeOf(area[0]), placeOf(area[1]), where && g ? g.bounds(g.now()) : null)) asked.current = { grade: next };
    else ask({ grade: next });
  }, [hold, ask, drafts]);
  const dragLook = useCallback((next: ColourLook) => void (live.current.nothing || (hold(), ask({ look: next }))), [hold, ask]);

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
  // the one colour alone: drawn again when it changes, or another recording (or another cut's colour) comes on screen
  const one = only?.(grade);
  const alone = one ? JSON.stringify(one) : null;
  const under = alone ? view : null; // or when what is under it does: an undo, the match, another window
  useEffect(() => {
    settle();
    if (!alone && !(held && finer)) return;
    const place = () => {
      const { finer: where, ground: g } = live.current;
      return `${shownNow()?.rec} ${where && g ? g.bounds(g.now())?.[0] : ""}`;
    };
    let was = place();
    const t = window.setInterval(() => {
      const is = place();
      if (is === was) return;
      was = is;
      if (live.current.moving) ask(asked.current);
      else settle();
    }, 150);
    return () => window.clearInterval(t);
  }, [alone, under, settle, held, finer, ask]);

  const now = useCallback(() => {
    const { target: at, grade: g, finer: where, ground: place } = live.current;
    return { key: targetKey(at), level: { ...levelOf(at), ...(where && place && { t: place.now() }) }, grade: g };
  }, []);

  return { now, target, held: held !== null, grade, look, ownLook: target.kind === "set" || !!own, drag, save, setEnd, dragLook, saveLook };
}

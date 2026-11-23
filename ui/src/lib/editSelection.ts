/**
 * Selection on the EDIT lane: one shot or a run of whole shots (UX spec Ruling 17: range selection
 * snaps to whole shots). Kept by time, not by index, so it survives a re-roll that moves shots around.
 * Pure helpers; the state itself lives in TimelineScreen (Task 9 reads it for the inspector and keys).
 */
import type { Shot } from "../api/types";
import { shotAt } from "./edit";

/** The selected whole shots span `[start, end)` in master seconds. */
export interface EditSelection {
  /** "shot": exactly one shot. "range": two or more whole shots. */
  kind: "shot" | "range";
  /** start of the first selected shot */
  start: number;
  /** end of the last selected shot */
  end: number;
  /** start of the shot the range grew from: the end that stays put when extending */
  anchor: number;
}

const EPS = 1e-3;

export const shotSelection = (shot: Pick<Shot, "start" | "end">): EditSelection => ({
  kind: "shot",
  start: shot.start,
  end: shot.end,
  anchor: shot.start,
});

/** Index of the shot at `t`; before the first shot the first, after the last the last (a drag may leave the edit). */
function nearestIndex(shots: Shot[], t: number): number {
  let idx = 0;
  for (let i = 0; i < shots.length; i++) if (shots[i].start <= t + 1e-9) idx = i;
  return idx;
}

const indexOfStart = (shots: Shot[], start: number): number => {
  const i = shots.findIndex((s) => Math.abs(s.start - start) < EPS);
  return i >= 0 ? i : nearestIndex(shots, start);
};

function fromIndexes(shots: Shot[], anchor: number, focus: number): EditSelection {
  const lo = Math.min(anchor, focus);
  const hi = Math.max(anchor, focus);
  return {
    kind: lo === hi ? "shot" : "range",
    start: shots[lo].start,
    end: shots[hi].end,
    anchor: shots[anchor].start,
  };
}

/** The whole shots from the one at time `a` to the one at time `b` (either order); null with no shots. */
export function rangeSelection(shots: Shot[], a: number, b: number): EditSelection | null {
  if (!shots.length) return null;
  return fromIndexes(shots, nearestIndex(shots, a), nearestIndex(shots, b));
}

/** The shots a selection covers. */
export const selectedShots = (shots: Shot[], sel: EditSelection | null): Shot[] =>
  sel ? shots.filter((s) => s.start >= sel.start - EPS && s.end <= sel.end + EPS) : [];

/**
 * ⇧-click: grow (or shrink) the selection from its anchor to the shot at `t`. With no selection the
 * shot at `t` is selected alone.
 */
export function extendTo(shots: Shot[], sel: EditSelection | null, t: number): EditSelection | null {
  if (!shots.length) return null;
  if (!sel) return shotSelection(shots[nearestIndex(shots, t)]);
  return fromIndexes(shots, indexOfStart(shots, sel.anchor), nearestIndex(shots, t));
}

/** ⇧, / ⇧.: move the free end of the selection one shot. With none, start from the shot at `t`. */
export function extendBy(shots: Shot[], sel: EditSelection | null, t: number, dir: 1 | -1): EditSelection | null {
  if (!shots.length) return null;
  if (!sel) {
    const here = shotAt(shots, t) ?? shots[nearestIndex(shots, t)];
    const i = shots.indexOf(here);
    return fromIndexes(shots, i, Math.min(shots.length - 1, Math.max(0, i + dir)));
  }
  const anchor = indexOfStart(shots, sel.anchor);
  const lo = indexOfStart(shots, sel.start);
  const hi = nearestIndex(shots, sel.end - EPS);
  const focus = anchor === lo ? hi : lo;
  return fromIndexes(shots, anchor, Math.min(shots.length - 1, Math.max(0, focus + dir)));
}

/**
 * `,` / `.`: the cut to go to. Next: the first shot starting after `t`. Previous: the start of the shot
 * under `t`, or when `t` is already on it, the one before. Null at either end. A "continue" piece (the
 * same camera's next file) is no cut: it is skipped.
 */
export function cutTarget(shots: Shot[], t: number, dir: 1 | -1): Shot | null {
  if (dir === 1) return shots.find((s) => s.start > t + EPS && s.cut !== "continue") ?? null;
  for (let i = shots.length - 1; i >= 0; i--) if (shots[i].start < t - EPS && shots[i].cut !== "continue") return shots[i];
  return null;
}

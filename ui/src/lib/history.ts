/**
 * One undo history over three hooks (UX spec Ruling 7): the song map's, the edit's and the clip bank's
 * stacks are kept apart, each step stamped with the time of its change. Undo takes the newest top, redo
 * the oldest one (the step undone last). A redo step older than a change made since is dead: a new
 * change ends the redo line, whichever hook it was made in.
 */
export type HistorySide = "map" | "edit" | "clips";

/** `at` of the next undo / redo step of each hook, or null when it has none. The clip bank's are optional (a screen without clips omits them). */
export interface HistoryTops {
  mapUndo: number | null;
  mapRedo: number | null;
  editUndo: number | null;
  editRedo: number | null;
  clipsUndo?: number | null;
  clipsRedo?: number | null;
}

type Cand = [HistorySide, number | null | undefined];
const present = (c: Cand[]): [HistorySide, number][] => c.filter((x): x is [HistorySide, number] => x[1] != null);

/** The newest undo step wins; on a tie the edit, then the clips, then the map. */
export function undoSide(t: HistoryTops): HistorySide | null {
  const c = present([["edit", t.editUndo], ["clips", t.clipsUndo], ["map", t.mapUndo]]);
  if (!c.length) return null;
  return c.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** The oldest redo step wins, if it is newer than every undo step; on a tie the map, then the clips, then the edit. */
export function redoSide(t: HistoryTops): HistorySide | null {
  const newest = Math.max(t.mapUndo ?? -Infinity, t.editUndo ?? -Infinity, t.clipsUndo ?? -Infinity);
  const c = present([["map", t.mapRedo], ["clips", t.clipsRedo], ["edit", t.editRedo]]).filter(([, at]) => at > newest);
  if (!c.length) return null;
  return c.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
}

/**
 * A fresh change (a new undo step, not an undo or redo that brings an old one back) ends the redo line
 * of the other hooks. A fresh step is stamped later than every step seen before it. Returns which hook's
 * redo stack to clear, and the new high-water mark.
 */
export function freshChange(
  t: HistoryTops,
  seenMax: number,
): { clearMapRedo: boolean; clearEditRedo: boolean; clearClipsRedo: boolean; seenMax: number } {
  const fresh = (at: number | null | undefined) => at != null && at > seenMax;
  const map = fresh(t.mapUndo);
  const edit = fresh(t.editUndo);
  const clips = fresh(t.clipsUndo);
  const all = [t.mapUndo, t.mapRedo, t.editUndo, t.editRedo, t.clipsUndo, t.clipsRedo].filter((x): x is number => x != null);
  return {
    clearMapRedo: edit || clips,
    clearEditRedo: map || clips,
    clearClipsRedo: map || edit,
    seenMax: Math.max(seenMax, ...all),
  };
}

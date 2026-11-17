/**
 * One undo history over two hooks (UX spec Ruling 7): the song map's stack and the edit's stack are
 * kept apart, each step stamped with the time of its change. Undo takes the newer top, redo the older
 * one (the step undone last). A redo step older than a change made since is dead: a new change ends
 * the redo line, whichever hook it was made in.
 */
export type HistorySide = "map" | "edit";

/** `at` of the next undo / redo step of each hook, or null when it has none. */
export interface HistoryTops {
  mapUndo: number | null;
  mapRedo: number | null;
  editUndo: number | null;
  editRedo: number | null;
}

export function undoSide(t: HistoryTops): HistorySide | null {
  if (t.mapUndo === null && t.editUndo === null) return null;
  if (t.editUndo === null) return "map";
  if (t.mapUndo === null) return "edit";
  return t.editUndo >= t.mapUndo ? "edit" : "map";
}

export function redoSide(t: HistoryTops): HistorySide | null {
  const newest = Math.max(t.mapUndo ?? -Infinity, t.editUndo ?? -Infinity);
  const map = t.mapRedo !== null && t.mapRedo > newest ? t.mapRedo : null;
  const edit = t.editRedo !== null && t.editRedo > newest ? t.editRedo : null;
  if (map === null && edit === null) return null;
  if (edit === null) return "map";
  if (map === null) return "edit";
  return map <= edit ? "map" : "edit";
}

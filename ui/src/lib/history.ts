/**
 * One undo history over the screen's hooks (UX spec Ruling 7): the song map's, the edit's, the clip bank's, the export
 * settings', and with a clip open its own edit's and the cameras' framing: the stacks are kept apart, each step stamped with the time of its change. Undo takes the newest top, redo
 * the oldest one (the step undone last). A redo step older than a change made since is dead: a new
 * change ends the redo line, whichever hook it was made in.
 */
export type HistorySide = "map" | "edit" | "clips" | "export" | "clipEdit" | "framing";

/** `at` of the next undo / redo step of each hook, or null when it has none. The clip bank's are optional (a screen without clips omits them). */
export interface HistoryTops {
  mapUndo: number | null;
  mapRedo: number | null;
  editUndo: number | null;
  editRedo: number | null;
  clipsUndo?: number | null;
  clipsRedo?: number | null;
  /** the export settings'; optional like the clip bank's */
  exportUndo?: number | null;
  exportRedo?: number | null;
  /** the open clip's own edit and the cameras' vertical framing; optional like the clip bank's */
  clipEditUndo?: number | null;
  clipEditRedo?: number | null;
  framingUndo?: number | null;
  framingRedo?: number | null;
}

type Cand = [HistorySide, number | null | undefined];
const present = (c: Cand[]): [HistorySide, number][] => c.filter((x): x is [HistorySide, number] => x[1] != null);

/** The newest undo step wins; on a tie the edit, the clip's edit, the framing, the clips, the export settings, then the map. */
export function undoSide(t: HistoryTops): HistorySide | null {
  const c = present([["edit", t.editUndo], ["clipEdit", t.clipEditUndo], ["framing", t.framingUndo], ["clips", t.clipsUndo], ["export", t.exportUndo], ["map", t.mapUndo]]);
  if (!c.length) return null;
  return c.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

/** The oldest redo step wins, if it is newer than every undo step; on a tie the map, the export settings, the clips, the framing, the clip's edit, then the edit. */
export function redoSide(t: HistoryTops): HistorySide | null {
  const newest = Math.max(...[t.mapUndo, t.editUndo, t.clipsUndo, t.exportUndo, t.clipEditUndo, t.framingUndo].map((x) => x ?? -Infinity));
  const c = present([["map", t.mapRedo], ["export", t.exportRedo], ["clips", t.clipsRedo], ["framing", t.framingRedo], ["clipEdit", t.clipEditRedo], ["edit", t.editRedo]]).filter(([, at]) => at > newest);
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
): {
  clearMapRedo: boolean;
  clearEditRedo: boolean;
  clearClipsRedo: boolean;
  clearExportRedo: boolean;
  clearClipEditRedo: boolean;
  clearFramingRedo: boolean;
  seenMax: number;
} {
  const fresh = (at: number | null | undefined) => at != null && at > seenMax;
  const map = fresh(t.mapUndo);
  const edit = fresh(t.editUndo);
  const clips = fresh(t.clipsUndo);
  const exp = fresh(t.exportUndo);
  const clipEdit = fresh(t.clipEditUndo);
  const framing = fresh(t.framingUndo);
  const all = [t.mapUndo, t.mapRedo, t.editUndo, t.editRedo, t.clipsUndo, t.clipsRedo, t.exportUndo, t.exportRedo, t.clipEditUndo, t.clipEditRedo, t.framingUndo, t.framingRedo].filter(
    (x): x is number => x != null,
  );
  return {
    clearMapRedo: edit || clips || exp || clipEdit || framing,
    clearEditRedo: map || clips || exp || clipEdit || framing,
    clearClipsRedo: map || edit || exp || clipEdit || framing,
    clearExportRedo: map || edit || clips || clipEdit || framing,
    clearClipEditRedo: map || edit || clips || exp || framing,
    clearFramingRedo: map || edit || clips || exp || clipEdit,
    seenMax: Math.max(seenMax, ...all),
  };
}

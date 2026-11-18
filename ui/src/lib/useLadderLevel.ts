/**
 * Which ladder level the Cuts and Motion panels show (one level for both steps). The selection
 * decides: nothing → whole set, a section → that section, a song → that song, one cut → that cut, several cuts or sections → a range (a drop
 * flag → the section it starts). A crumb or a Section types row moves the panel to another level
 * until the selection changes.
 */
import { useCallback, useMemo, useState } from "react";
import type { AnalysisData, Shot } from "../api/types";
import { shotAt } from "./edit";
import type { EditSelection } from "./editSelection";
import type { Level } from "./ladder";
import type { Resolved, Selection } from "./songMap";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
const SET: Level = { kind: "set" };
const EPS = 1e-6;

export function levelOf(editSel: EditSelection | null, resolved: Resolved | null, data: Data | null, shots: Shot[]): Level {
  if (editSel) {
    if (editSel.kind === "range") return { kind: "range", start: editSel.start, end: editSel.end };
    return shotAt(shots, editSel.start + EPS) ? { kind: "cut", t: editSel.start } : SET;
  }
  if (!resolved || !data) return SET;
  switch (resolved.kind) {
    case "part":
      return { kind: "section", partId: resolved.part.id };
    case "song":
      return { kind: "song", songId: resolved.song.id };
    case "range":
      return { kind: "range", start: resolved.start, end: resolved.end };
    case "drop": {
      const p = data.parts.find((x) => resolved.drop.t >= x.start - 0.01 && resolved.drop.t < x.end - EPS);
      return p ? { kind: "section", partId: p.id } : SET;
    }
    default:
      return SET;
  }
}

/** A level that no longer exists (re-analysis, an edit that moved) reads as the whole set. */
function valid(l: Level, data: Data | null, shots: Shot[]): boolean {
  switch (l.kind) {
    case "section":
      return !!data?.parts.some((p) => p.id === l.partId);
    case "song":
      return !!data?.songs.some((s) => s.id === l.songId);
    case "kind":
      return !!data?.parts.some((p) => p.kind === l.part);
    case "cut":
      return !!shotAt(shots, l.t + EPS);
    default:
      return true;
  }
}

/** Selections compared by what they select, not by object: a new object for the same cut keeps the crumb. */
const sameEdit = (a: EditSelection | null, b: EditSelection | null) =>
  a === b || (!!a && !!b && a.kind === b.kind && Math.abs(a.start - b.start) < EPS && Math.abs(a.end - b.end) < EPS);
const sameMap = (a: Selection | null, b: Selection | null) => a === b || (!!a && !!b && a.kind === b.kind && a.t === b.t && a.t2 === b.t2);

export function useLadderLevel(editSel: EditSelection | null, mapSel: Selection | null, resolved: Resolved | null, data: Data | null, shots: Shot[]) {
  const [moved, setMoved] = useState<{ level: Level; e: EditSelection | null; m: Selection | null } | null>(null);
  const fromSel = useMemo(() => levelOf(editSel, resolved, data, shots), [editSel, resolved, data, shots]);
  const want = moved && sameEdit(moved.e, editSel) && sameMap(moved.m, mapSel) ? moved.level : fromSel;
  const level = useMemo(() => (valid(want, data, shots) ? want : SET), [want, data, shots]);
  const setLevel = useCallback((l: Level) => setMoved({ level: l, e: editSel, m: mapSel }), [editSel, mapSel]);
  /** clicking empty timeline: the whole set, whatever a crumb said */
  const reset = useCallback(() => setMoved((m) => (m === null ? m : null)), []);
  return { level, setLevel, reset };
}

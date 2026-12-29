/** What the song map strip's two rows share: their props, a drag, and where a span sits on the track. */
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { AnalysisData, GridBeat } from "../../api/types";
import type { MapState, Resolved, SelectFn, Selection } from "../../lib/songMap";
import { timeToX, type View } from "../../lib/timeline";
import type { CustomMark } from "../../lib/ladder";
import { stepBeat, stepDownbeat, type Edit, type Optimistic } from "../../lib/songMapEdit";
import { topLayerOpen } from "../../ui/layers";
import type { ClipUi } from "../../lib/useClipBank";
import type { EditCtx, MenuItem } from "../SongMapActions";

/** Edit hooks for the strip (absent: display only). */
export interface StripEditor {
  onEdit: (e: Edit) => void;
  /** a drag in progress, drawn at its target; null when it ends */
  onPreview: (o: Optimistic | null) => void;
  /** auto-follow is suspended while a drag is active */
  onDragActive: (on: boolean) => void;
  /** pan the view by dt seconds (edge auto-pan) */
  onPan: (dt: number) => void;
  onPlayFrom: (t: number) => void;
  onRename: (sel: Selection) => void;
  playheadSong: number;
  now: () => number;
  /** the clip bank: Add as clip in the drop menu */
  clip?: ClipUi;
}

export interface DragState {
  /** edge: between two sections; music: where the music starts or ends */
  kind: "drop" | "boundary" | "edge" | "music";
  originT: number;
  to: GridBeat;
}

export interface StripProps {
  state: MapState;
  view: View;
  widthPx: number;
  selection: Resolved | null;
  /** the raw selection (for ⇧-click ranges) */
  rawSelection: Selection | null;
  onSelect: SelectFn;
  /** lane-note action: Retry / Re-run analysis (POST) */
  onRerun: () => void;
  /** lane-note action after a failed GET: fetch the analysis again */
  onReload: () => void;
  /** why Re-run / Retry is disabled (shown beside it), or null */
  rerunBlocked: string | null;
  /** the master's length: the strip is veiled outside 0..masterDuration */
  masterDuration: number;
  editor?: StripEditor;
  /** a picked song's floating bar: not on a step that dims the song rows, where it can't be read */
  songBar?: boolean;
  /** "Show suggested drops" is off: possible drops are not drawn (the Maybe list still has them) */
  hidePossible?: boolean;
  /** "Show beat warnings" is off: no Beat unsure / Bar start unsure marks */
  hideWarnings?: boolean;
  /** Cuts: songs and sections with their own setting (lib/ladder customMarks): an accent dot and ", has its own setting" */
  marks?: CustomMark[];
  /** a possible new song's mark was clicked: play from 2 bars before it */
  onSongMaybe?: (t: number) => void;
}

export interface RowEdit {
  /** edits allowed (an editor and not read-only) */
  editable: boolean;
  startDrag: (e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => void;
  drag: DragState | null;
  openMenu: (e: ReactMouseEvent, items: MenuItem[]) => void;
  editor?: StripEditor;
  ctx: EditCtx | null;
}

export interface DragSpec {
  kind: DragState["kind"];
  originT: number;
  /** where the pointer at `t` lands; `anyBeat`: ⌥ is held (any beat, not only bar lines) */
  target: (t: number, anyBeat: boolean) => GridBeat | null;
  commit: (to: GridBeat) => Edit;
  preview: (to: number) => Optimistic;
}

export const inView = (a: number, b: number, v: View) => b >= v.start && a <= v.end;

/** Clipped left / width of [a, b] on the track. */
export function span(a: number, b: number, view: View, widthPx: number) {
  const x0 = timeToX(a, view, widthPx);
  const x1 = timeToX(b, view, widthPx);
  const left = Math.max(0, x0);
  const right = Math.min(widthPx, x1);
  return { left, width: Math.max(0, right - left), clipL: x0 < 0, clipR: x1 > widthPx };
}

/** A grip's keys: ← → move it a bar, ⌥ ← → a beat (`step` gets the signed count and whether it is beats). */
export function gripKeys(step: (n: number, beats: boolean) => void) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || topLayerOpen()) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's own ← → step the playhead, ⌥ ← → move the selected drop
    if (!e.repeat) step(e.key === "ArrowRight" ? 1 : -1, e.altKey);
  };
}

/** The grid line `n` bars (beats) from `t`, or null past the grid. */
export const stepLine = (data: AnalysisData, t: number, n: number, beats: boolean) => (beats ? stepBeat(data.grid, t, n) : stepDownbeat(data.grid, t, n));

/** ", has its own setting" before the label's full stop when the item carries the custom dot */
export const ownSuffix = (label: string, own: boolean) => (own ? `${label.slice(0, -1)}, has its own setting.` : label);
export const hasMark = (marks: CustomMark[] | undefined, level: CustomMark["level"], t: number) => !!marks?.some((m) => m.level === level && Math.abs(m.t - t) < 1e-6);

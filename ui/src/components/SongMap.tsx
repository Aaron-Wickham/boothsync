import { songKey, songKeyTitle } from "../lib/musicWords";
import { useEdgeDrag } from "../lib/edgeDrag";
import { useRowStop } from "../lib/useRowStop";
import { plural } from "../lib/editPanel";
import { HeadDot, TrackHead } from "./TrackHead";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop, GridBeat } from "../api/types";
import {
  barNumbers,
  COPY,
  beatPeriod,
  barsIn,
  chipLayout,
  dropAccessibleName,
  fitLabel,
  fmtShort,
  fmtTime,
  HIT_PX,
  hiddenPossible,
  possibleHeadHidden,
  hitTest,
  kindWord,
  needsCheck,
  partLabel,
  partSong,
  songBpmText,
  songName,
  type MapState,
  type Resolved,
  type SelectFn,
  type Selection,
} from "../lib/songMap";
import { timeToX, xToTime, type View } from "../lib/timeline";
import { describeError } from "../lib/errors";
import type { CustomMark } from "../lib/ladder";
import {
  boundaryDragTarget,
  DRAG_THRESHOLD_PX,
  dragReadout,
  downbeatTicks,
  dropDragTarget,
  EDGE_PAN_PX,
  edits,
  musicEdgeTarget,
  partEdgeTarget,
  partWord,
  PAUSED,
  stepBeat,
  stepDownbeat,
  type Edit,
  type Optimistic,
} from "../lib/songMapEdit";
import { topLayerOpen } from "../ui/layers";
import ConfirmDialog from "./ConfirmDialog";
import type { ClipUi } from "../lib/useClipBank";
import { ContextMenu, itemMenu, type EditCtx, type MenuItem } from "./SongMapActions";
import { MenuButton, type MenuItem as UiMenuItem } from "../ui/Menu";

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

interface DragState {
  /** edge: between two sections; music: where the music starts or ends */
  kind: "drop" | "boundary" | "edge" | "music";
  originT: number;
  to: GridBeat;
}

/** The possible-drop head is this tall (`--hit-min`): a press there promotes, below it selects. */
const HEAD_PX = 24;

export type { SelectFn } from "../lib/songMap";

interface StripProps {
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

interface RowEdit {
  /** edits allowed (an editor and not read-only) */
  editable: boolean;
  startDrag: (e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => void;
  drag: DragState | null;
  openMenu: (e: ReactMouseEvent, items: MenuItem[]) => void;
  editor?: StripEditor;
  ctx: EditCtx | null;
}

interface DragSpec {
  kind: DragState["kind"];
  originT: number;
  /** where the pointer at `t` lands; `anyBeat`: ⌥ is held (any beat, not only bar lines) */
  target: (t: number, anyBeat: boolean) => GridBeat | null;
  commit: (to: GridBeat) => Edit;
  preview: (to: number) => Optimistic;
}

const inView = (a: number, b: number, v: View) => b >= v.start && a <= v.end;

/** Clipped left / width of [a, b] on the track. */
function span(a: number, b: number, view: View, widthPx: number) {
  const x0 = timeToX(a, view, widthPx);
  const x1 = timeToX(b, view, widthPx);
  const left = Math.max(0, x0);
  const right = Math.min(widthPx, x1);
  return { left, width: Math.max(0, right - left), clipL: x0 < 0, clipR: x1 > widthPx };
}

/** A grip's keys: ← → move it a bar, ⌥ ← → a beat (`step` gets the signed count and whether it is beats). */
function gripKeys(step: (n: number, beats: boolean) => void) {
  return (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || topLayerOpen()) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's own ← → step the playhead, ⌥ ← → move the selected drop
    if (!e.repeat) step(e.key === "ArrowRight" ? 1 : -1, e.altKey);
  };
}

/** The grid line `n` bars (beats) from `t`, or null past the grid. */
const stepLine = (data: AnalysisData, t: number, n: number, beats: boolean) => (beats ? stepBeat(data.grid, t, n) : stepDownbeat(data.grid, t, n));

/** A music edge's drag (the first song's left edge, the last song's right edge). */
function musicSpec(data: AnalysisData, edge: "start" | "end"): DragSpec {
  const from = edge === "start" ? data.music_span[0] : data.music_span[1];
  return {
    kind: "music",
    originT: from,
    target: (t, anyBeat) => musicEdgeTarget(data, edge, t, anyBeat),
    commit: (to) => edits.moveMusicEdge(edge, to),
    preview: (to) => ({ kind: "music", edge, to }),
  };
}

/** Move a music edge from the keyboard: a bar (⌥ a beat) on the grid, the same in seconds off it. */
function nudgeMusic(data: AnalysisData, edge: "start" | "end", n: number, beats: boolean, onEdit: (e: Edit) => void) {
  const from = edge === "start" ? data.music_span[0] : data.music_span[1];
  const line = stepLine(data, from, n, beats);
  const to = musicEdgeTarget(data, edge, line ? line.t : from + n * (beats ? 1 : 4) * beatPeriod(data.grid), beats);
  if (to && Math.abs(to.t - from) > 1e-6) onEdit(edits.moveMusicEdge(edge, to));
}

const selectedDrop = (sel: Resolved | null, d: EffectiveDrop) => (sel?.kind === "drop" || sel?.kind === "possible") && sel.drop === d;

/** Room one digit of a song's number needs, with its padding (px). */
const NUM_MIN_PX = 11;

/** Songs row: one block per song, a boundary hit zone at each song start after the first. */
/** ", has its own setting" before the label's full stop when the item carries the custom dot */
const ownSuffix = (label: string, own: boolean) => (own ? `${label.slice(0, -1)}, has its own setting.` : label);
const hasMark = (marks: CustomMark[] | undefined, level: CustomMark["level"], t: number) => !!marks?.some((m) => m.level === level && Math.abs(m.t - t) < 1e-6);

function SongsRow({ data, view, widthPx, selection, onSelect, edit, marks, onSongMaybe }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "onSelect" | "marks" | "onSongMaybe">) {
  const stop = useRowStop();
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return; // a right-click opens the menu for what's under it: it never selects or drags
    if (e.button !== 0 || widthPx <= 0) return;
    const row = e.currentTarget;
    const x = e.clientX - row.getBoundingClientRect().left;
    // the music's start and end grips (editable only): before the song starts they sit on
    const edge = edit.editable ? (["start", "end"] as const).find((m) => Math.abs(timeToX(data.music_span[m === "start" ? 0 : 1], view, widthPx) - x) <= HIT_PX) : undefined;
    if (edge) {
      e.preventDefault();
      e.stopPropagation(); // a grip drags, never scrubs
      const i = edge === "start" ? 0 : data.songs.length - 1;
      if (data.songs[i]) onSelect({ kind: "song", t: data.songs[i].start }, null); // its song, with the grips
      edit.startDrag(e, row, musicSpec(data, edge));
      return;
    }
    const index = data.songs.findIndex((s, i) => i > 0 && Math.abs(timeToX(s.start, view, widthPx) - x) <= HIT_PX);
    if (index > 0) {
      const start = data.songs[index].start;
      e.preventDefault();
      e.stopPropagation(); // a boundary is selected (and dragged), never scrubbed
      onSelect({ kind: "boundary", t: start }, start);
      if (edit.editable)
        edit.startDrag(e, row, {
          kind: "boundary",
          originT: start,
          target: (t) => boundaryDragTarget(data, index, t),
          commit: (to) => edits.moveBoundary(data, index, to),
          preview: (to) => ({ kind: "boundary", from: start, to }),
        });
      return;
    }
    const t = xToTime(x, view, widthPx);
    if (data.songs.some((s) => t >= s.start && t < s.end)) onSelect({ kind: "song", t }, null); // the track seeks to the point
  };
  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!edit.ctx || widthPx <= 0) return;
    const t = xToTime(e.clientX - e.currentTarget.getBoundingClientRect().left, view, widthPx);
    const i = data.songs.findIndex((s) => t >= s.start && t < s.end);
    if (i < 0) return;
    edit.openMenu(e, itemMenu({ kind: "song", song: data.songs[i], index: i }, edit.ctx, t));
  };
  // a selected song shows grips on its two edges (the song boundaries, or the music's start / end)
  const songOn = selection?.kind === "song" ? selection.index : -1;
  const musicGrip = (m: "start" | "end") => {
    const t = data.music_span[m === "start" ? 0 : 1];
    if (!inView(t, t, view)) return null;
    const left = `${timeToX(t, view, widthPx)}px`;
    const words = m === "start" ? "Music starts" : "Music ends";
    const on = songOn === (m === "start" ? 0 : data.songs.length - 1);
    // read-only: the line stays, the grip goes
    if (!edit.editable) return <span key={`m${m}`} className={`music-edge ${m}`} style={{ left }} aria-hidden="true" />;
    return (
      <button
        key={`m${m}`}
        type="button"
        className={`music-edge ${m} grip${on ? " grip-on" : ""}`}
        style={{ left }}
        data-t={t}
        title={`${words}. Drag to move; hold ⌥ to snap to any beat.`}
        aria-label={`${words}, ${fmtTime(t)}. Drag to move.`}
        aria-keyshortcuts="ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight"
        onKeyDown={edit.editor ? gripKeys((n, beats) => nudgeMusic(data, m, n, beats, edit.editor!.onEdit)) : undefined}
      />
    );
  };
  return (
    <div {...stop} className="tl-songs" data-testid="songs-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {(edit.drag?.kind === "boundary" || edit.drag?.kind === "music") && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
      {musicGrip("start")}
      {(data.song_maybes ?? []).filter((t) => inView(t, t, view)).map((t) => (
        // a possible song change: click to hear it (it is answered in the summary panel's Possible new songs)
        <button
          key={`m${t}`}
          type="button"
          className="song-maybe-mark"
          style={{ left: `${timeToX(t, view, widthPx)}px` }}
          title={`Possible new song at ${fmtShort(t)}. Click to hear it.`}
          aria-label={`Possible new song at ${fmtShort(t)}. Play from 2 bars before.`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onSongMaybe?.(t)}
        />
      ))}
      {data.songs.map((s, i) => {
        // in time order: the boundary at a song's start comes before the song (it sits above it by z-index)
        const bar = i > 0 ? barsIn(data.grid, s.start, s.end)?.[0] : undefined;
        const boundaryOn = selection?.kind === "boundary" && selection.index === i;
        const gripOn = edit.editable && (songOn === i || songOn === i - 1);
        const boundary =
          i > 0 && inView(s.start, s.start, view) ? (
            <button
              key={`b${s.start}`}
              type="button"
              className={`song-boundary${boundaryOn ? " selected" : ""}${gripOn ? " grip-on" : ""}`}
              style={{ left: `${timeToX(s.start, view, widthPx)}px` }}
              aria-label={`Song boundary between ${songName(data.songs[i - 1], i - 1)} and ${songName(s, i)}${bar ? `, bar ${bar}` : ""}.`}
              aria-current={boundaryOn || undefined}
              onClick={(e) => e.detail === 0 && onSelect({ kind: "boundary", t: s.start }, s.start)}
            />
          ) : null;
        if (!inView(s.start, s.end, view)) return boundary;
        const g = span(s.start, s.end, view, widthPx);
        const name = songName(s, i);
        const tempo = songBpmText(data.grid, s);
        // the key rides with the tempo ("128.0 BPM · 8A"): a DJ reads them together
        const key = songKey(s);
        const bpm = [tempo, key].filter(Boolean).join(" · ");
        const keyTitle = songKeyTitle(s);
        const shown = fitLabel(g.width, [bpm ? `${name} · ${bpm}` : name, tempo ? `${name} · ${tempo}` : name, name]);
        // too narrow for its name: its number, so no song is an empty box
        const num = shown || g.width < NUM_MIN_PX * String(i + 1).length ? "" : String(i + 1);
        const current = selection?.kind === "song" && selection.song === s;
        const own = hasMark(marks, "song", s.start);
        return [
          boundary,
          <button
            key={`${s.start}`}
            type="button"
            className={`song${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
            style={{ left: `${g.left}px`, width: `${g.width}px` }}
            title={[name, tempo, keyTitle].filter(Boolean).join(" · ")}
            aria-label={ownSuffix(`${name}${tempo ? `, ${tempo}` : ""}${key ? `, key ${keyTitle}` : ""}, ${fmtTime(s.start)} to ${fmtTime(s.end)}.`, own)}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "song", t: s.start }, s.start)}
            onDoubleClick={() => edit.editor?.onRename({ kind: "song", t: s.start })}
          >
            {shown && <span className="song-name">{name}</span>}
            {num && <span className="song-num" aria-hidden="true">{num}</span>}
            {shown && shown !== name && <span className="mono muted song-bpm">{`\u00a0· ${shown === `${name} · ${bpm}` ? bpm : tempo}`}</span>}
            {own && <span className="custom-dot" aria-hidden="true" />}
          </button>,
        ];
      })}
      {musicGrip("end")}
    </div>
  );
}

/** Parts row: parts, grid spans, possible drops and drops in time order (stacked by z-index), bar numbers. */
function PartsRow({ data, view, widthPx, selection, rawSelection, onSelect, edit, hidePossible, hideWarnings, marks }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "rawSelection" | "onSelect" | "hidePossible" | "hideWarnings" | "marks">) {
  const stop = useRowStop();
  const markers = useMemo(
    () => data.drops.filter((d) => d.visible || !hidePossible).map((d) => ({ kind: d.visible ? ("drop" as const) : ("possible" as const), t: d.t, drop: d })),
    [data.drops, hidePossible],
  );
  const songOf = (p: AnalysisData["parts"][number]) => {
    const s = partSong(data, p);
    return s ? songName(s.song, s.index) : "";
  };

  // the edges between adjacent sections that take a grip: in view, and not under a drop's mark (a
  // drop starts its drop section: drag the drop)
  const edges = useMemo(() => data.parts.flatMap((p, i) => (i > 0 && Math.abs(data.parts[i - 1].end - p.start) < 1e-6 ? [{ index: i, t: p.start }] : [])), [data.parts]);
  const gripEdges = edit.editable
    ? edges.filter((g) => inView(g.t, g.t, view) && !markers.some((m) => Math.abs(timeToX(m.t, view, widthPx) - timeToX(g.t, view, widthPx)) <= HIT_PX))
    : [];
  const edgeSpec = (index: number): DragSpec => {
    const from = data.parts[index].start;
    return {
      kind: "edge",
      originT: from,
      target: (t, anyBeat) => partEdgeTarget(data, index, t, anyBeat),
      commit: (to) => edits.movePartEdge(data, index, to),
      preview: (to) => ({ kind: "edge", from, to }),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return; // a right-click opens the menu for what's under it: it never selects or drags
    if (e.button !== 0 || widthPx <= 0) return;
    const row = e.currentTarget;
    const box = row.getBoundingClientRect();
    const x = e.clientX - box.left;
    const m = hitTest(markers, x, view, widthPx);
    if (m) {
      e.preventDefault();
      e.stopPropagation(); // pointer down on a drop never starts a scrub
      const d = m.drop;
      // the possible drop's head promotes it in one click; the dashed line below it (or a possible
      // drop whose head is hidden because another marker is close) selects
      if (m.kind === "possible" && edit.editable && edit.editor && e.clientY - box.top < HEAD_PX && !possibleHeadHidden(d, data.drops, view, widthPx)) {
        // promote on release inside the head: a press that drags off cancels
        const ed = edit.editor;
        const inHead = (ev: PointerEvent) => {
          const r = row.getBoundingClientRect();
          return Math.abs(ev.clientX - r.left - timeToX(d.t, view, widthPx)) <= HEAD_PX / 2 && ev.clientY - r.top >= 0 && ev.clientY - r.top < HEAD_PX;
        };
        const up = (ev: PointerEvent) => {
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", cancel);
          if (inHead(ev)) ed.onEdit(edits.promote(data, d));
        };
        const cancel = () => {
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", cancel);
        };
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", cancel);
        return;
      }
      onSelect({ kind: m.kind, t: m.t }, m.t);
      if (m.kind === "drop" && edit.editable)
        edit.startDrag(e, row, {
          kind: "drop",
          originT: d.t,
          target: (t) => dropDragTarget(data, d, t),
          commit: (to) => edits.moveDrop(data, d, to),
          preview: (to) => ({ kind: "move", from: d.t, to }),
        });
      return;
    }
    // a section edge: drag it (a press without a drag selects the section under the pointer)
    const g = gripEdges.reduce<{ index: number; t: number; d: number } | null>((best, q) => {
      const d = Math.abs(timeToX(q.t, view, widthPx) - x);
      return d <= HIT_PX && (!best || d < best.d) ? { ...q, d } : best;
    }, null);
    if (g) {
      e.preventDefault();
      e.stopPropagation(); // a grip drags, never scrubs
      const at = xToTime(x, view, widthPx);
      onSelect({ kind: "part", t: at }, null);
      edit.startDrag(e, row, edgeSpec(g.index));
      return;
    }
    const chip = (e.target as Element).closest<HTMLElement>("[data-span]");
    const t = xToTime(x, view, widthPx);
    if (chip) {
      onSelect({ kind: chip.dataset.span as "unsure" | "contested", t: Number(chip.dataset.t) }, null);
      return;
    }
    if (!data.parts.some((p) => t >= p.start && t < p.end)) return;
    const anchor = rawSelection && (rawSelection.kind === "part" || rawSelection.kind === "range") ? rawSelection.t : null;
    if (e.shiftKey && anchor !== null) onSelect({ kind: "range", t: anchor, t2: t }, null);
    else onSelect({ kind: "part", t }, null);
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!edit.ctx || widthPx <= 0) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const m = hitTest(markers, x, view, widthPx);
    const tx = xToTime(x, view, widthPx);
    // the section whose chip was right-clicked (a short one's chip can be wider than its time), else the one at the pointer
    // (an edge grip may sit over a short chip: look under it too)
    const under = typeof document.elementsFromPoint === "function" ? document.elementsFromPoint(e.clientX, e.clientY) : [];
    const chip =
      (e.target as HTMLElement).closest<HTMLElement>("button.part[data-t]") ??
      (under.find((el) => el instanceof HTMLElement && el.matches("button.part[data-t]")) as HTMLElement | undefined) ??
      null;
    const byChip = chip ? data.parts.find((q) => q.start === Number(chip.dataset.t)) : undefined;
    const p = byChip ?? data.parts.find((q) => tx >= q.start && tx < q.end);
    const t = p ? Math.min(Math.max(tx, p.start), p.end) : tx;
    const item = m ? ({ kind: m.kind, drop: m.drop } as const) : p ? ({ kind: "part", part: p } as const) : null;
    if (!item) return;
    edit.openMenu(e, itemMenu(item, edit.ctx, item.kind === "part" ? t : undefined));
  };

  const inRange = (p: AnalysisData["parts"][number]) =>
    (selection?.kind === "part" && selection.part === p) || (selection?.kind === "range" && selection.parts.includes(p));

  // one list in time order (tab order follows time; stacking comes from z-index), ties by layer
  const items: { t: number; layer: number; node: ReactNode }[] = [];
  for (const p of data.parts) {
    if (!inView(p.start, p.end, view)) continue;
    const g = span(p.start, p.end, view, widthPx);
    const label = fitLabel(g.width, [partLabel(p)]);
    const bars = barsIn(data.grid, p.start, p.end);
    const song = songOf(p);
    const current = inRange(p);
    const own = hasMark(marks, "section", p.start);
    items.push({
      t: p.start,
      layer: 0,
      node: (
        <button
          key={`p${p.start}`}
          type="button"
          className={`part ${p.kind}${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
          style={{ left: `${g.left}px`, width: `${g.width}px` }}
          title={partLabel(p)}
          data-t={p.start}
          aria-label={ownSuffix(`${p.name ? `${p.name}, ` : ""}${kindWord(p.kind)}${song ? `, ${song}` : ""}${bars ? (bars[0] === bars[1] ? `, bar ${bars[0]}` : `, bars ${bars[0]} to ${bars[1]}`) : ""}.`, own)}
          aria-current={current || undefined}
          onClick={(e) => e.detail === 0 && onSelect({ kind: "part", t: p.start }, p.start)}
        >
          {label && <span className="part-label">{label}</span>}
          {own && <span className="custom-dot" aria-hidden="true" />}
        </button>
      ),
    });
  }
  for (const g of gripEdges) {
    const left = data.parts[g.index - 1];
    const right = data.parts[g.index];
    const on = inRange(left) || inRange(right);
    items.push({
      t: g.t,
      layer: -1, // between the two sections in tab order
      node: (
        <button
          key={`e${g.index}`}
          type="button"
          className={`part-edge grip${on ? " grip-on" : ""}`}
          style={{ left: `${timeToX(g.t, view, widthPx)}px` }}
          data-t={g.t}
          title="Drag to move this edge; hold ⌥ to snap to any beat."
          aria-label={`Edge between ${partWord(left)} and ${partWord(right)}, ${fmtTime(g.t)}. Drag to move.`}
          aria-keyshortcuts="ArrowLeft ArrowRight Alt+ArrowLeft Alt+ArrowRight"
          onKeyDown={gripKeys((n, beats) => {
            const line = stepLine(data, g.t, n, beats);
            const to = line && partEdgeTarget(data, g.index, line.t, beats);
            if (to && to.t === line.t) edit.editor?.onEdit(edits.movePartEdge(data, g.index, to));
          })}
        />
      ),
    });
  }
  const chips = hideWarnings ? [] : chipLayout(data.grid, view, widthPx);
  for (const c of chips) {
    const g = span(c.a, c.b, view, widthPx);
    const word = c.kind === "unsure" ? "Beat unsure" : "Bar start unsure";
    const current = selection?.kind === c.kind && selection.span[0] === c.a;
    items.push({
      t: c.a,
      layer: 1,
      node: (
        <div key={`${c.kind}${c.a}`} className={`grid-span ${c.kind}`} style={{ left: `${g.left}px`, width: `${g.width}px` }}>
          <button
            type="button"
            className={`span-chip${c.fits ? "" : " tight"}${current ? " selected" : ""}`}
            style={{ left: `${c.left - g.left}px` }}
            data-span={c.kind}
            data-t={c.a}
            aria-label={`${word}, ${fmtTime(c.a)} to ${fmtTime(c.b)}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: c.kind, t: c.a }, c.a)}
          >
            <span className="chip-text">{word}</span>
          </button>
        </div>
      ),
    });
  }
  for (const d of data.drops) {
    const current = selectedDrop(selection, d);
    // Show suggested drops off: the one the Drops › Maybe walk has selected is still drawn
    if (!inView(d.t, d.t, view) || (!d.visible && ((hidePossible && !current) || hiddenPossible(d, data.drops, view, widthPx)))) continue;
    const name = dropAccessibleName(data, d);
    const head = !d.visible && edit.editable && !possibleHeadHidden(d, data.drops, view, widthPx);
    items.push({
      t: d.t,
      layer: d.visible ? 3 : 2,
      node: d.visible ? (
        <button
          key={`d${d.t}`}
          type="button"
          className={`drop-flag${current ? " selected" : ""}`}
          style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
          title={name}
          data-t={d.t}
          aria-label={name}
          aria-current={current || undefined}
          onClick={(e) => e.detail === 0 && onSelect({ kind: "drop", t: d.t }, d.t)}
        >
          <span className="flag" aria-hidden="true" />
          {needsCheck(d) && (
            <span className="drop-check" aria-hidden="true" />
          )}
        </button>
      ) : (
        <button
          key={`q${d.t}`}
          type="button"
          className={`drop-flag possible${head ? "" : " no-head"}${current ? " selected" : ""}`}
          style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
          title={name}
          data-t={d.t}
          aria-label={name}
          aria-current={current || undefined}
          // keyboard activation selects (promote with the panel's Make it a drop, or D); the
          // mouse promotes from the head in onPointerDown
          onClick={(e) => e.detail === 0 && onSelect({ kind: "possible", t: d.t }, d.t)}
        >
          {head && (
            <span className="drop-head" aria-hidden="true">
              <span className="flag" />+
            </span>
          )}
        </button>
      ),
    });
  }
  items.sort((x, y) => x.t - y.t || x.layer - y.layer);

  return (
    <div {...stop} className="tl-parts" data-testid="parts-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {edit.drag && downbeatTicks(data.grid, view, widthPx).map((x) => <span key={`k${x}`} className="downbeat-tick" style={{ left: `${x}px` }} aria-hidden="true" />)}
      {(edit.drag?.kind === "drop" || edit.drag?.kind === "edge") && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
      {barNumbers(data.grid, view, widthPx, chips).map((b) => (
        <span key={`n${b.bar}`} className="bar-num mono" style={{ left: `${b.x}px` }} aria-hidden="true">
          {b.bar}
        </span>
      ))}
      {items.map((i) => i.node)}
    </div>
  );
}

/** Veils over the strip before master 0 and after the master's end (camera pre-roll and tail). */
function OutsideMaster({ view, widthPx, masterDuration }: { view: View; widthPx: number; masterDuration: number }) {
  if (widthPx <= 0) return null;
  const x0 = Math.min(widthPx, Math.max(0, timeToX(0, view, widthPx)));
  const x1 = Math.min(widthPx, Math.max(0, timeToX(masterDuration, view, widthPx)));
  return (
    <>
      {x0 > 0 && <span className="outside-master" style={{ left: 0, width: `${x0}px` }} aria-hidden="true" />}
      {x1 < widthPx && <span className="outside-master" style={{ left: `${x1}px`, width: `${widthPx - x1}px` }} aria-hidden="true" />}
    </>
  );
}

/** The song map strip: songs row and parts row between the ruler and the master lane. */
export const SongMapStrip = memo(function SongMapStrip(props: StripProps) {
  const { state, onRerun, onReload, rerunBlocked, view, widthPx, masterDuration, editor } = props;
  const data = state.data;
  const noteId = useId();
  const editable = !!editor && !state.readOnly && !!data && data.grid.beats.length > 0;
  const { drag, startDrag } = useDrag(view, widthPx, editor, data);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const noBeats = !!data && data.grid.beats.length === 0;
  const ctx = useMemo<EditCtx | null>(
    () =>
      editor && data
        ? { data, readOnly: state.readOnly || noBeats, blockedText: noBeats ? COPY.noBeats : PAUSED, onEdit: editor.onEdit, onPlayFrom: editor.onPlayFrom, onRename: editor.onRename, playheadSong: editor.playheadSong, now: editor.now, clip: editor.clip }
        : null,
    [editor, data, state.readOnly, noBeats],
  );
  const rowEdit: RowEdit = {
    editable,
    startDrag,
    drag,
    editor,
    ctx,
    openMenu: (e, items) => {
      if (!items.length) return;
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, items });
    },
  };
  const readout = drag && data ? dragReadout(data.grid, drag.originT, drag.to) : null;
  const action = state.note?.action;
  // a reload is a GET: only an unreachable engine blocks it
  const blocked = action === "reload" ? null : rerunBlocked;
  return (
    <div
      className={`song-map${state.dim ? " dim" : ""}${state.readOnly ? " read-only" : ""}`}
      role="group"
      aria-label={state.dim ? "Song map, out of date" : "Song map"}
      aria-describedby={state.note ? noteId : undefined}
    >
      {data && widthPx > 0 ? (
        <>
          <SongsRow data={data} {...props} edit={rowEdit} />
          <PartsRow data={data} {...props} edit={rowEdit} />
        </>
      ) : (
        <>
          <div className="tl-songs" data-testid="songs-row" />
          <div className="tl-parts" data-testid="parts-row" />
        </>
      )}
      <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
      {!drag && editable && data && props.songBar !== false && props.selection?.kind === "song" && editor && (
        <SongBar data={data} index={props.selection.index} view={view} widthPx={widthPx} editor={editor} />
      )}
      {drag && readout && (
        <FloatLine x={timeToX(drag.to.t, view, widthPx)} widthPx={widthPx}>
          <div className="popover drag-readout" role="status">
            <span className="mono">{readout.line1}</span>
            {readout.line2 && <span>{readout.line2}</span>}
          </div>
        </FloatLine>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} readOnly={!!ctx?.readOnly} reason={ctx?.blockedText ?? PAUSED} onClose={closeMenu} />}
      {state.note && (
        <span className="lane-note" id={noteId}>
          {state.note.text}
          {action && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" disabled={!!blocked} onClick={action === "reload" ? onReload : onRerun}>
                {action === "rerun" ? "Re-run analysis" : "Try again"}
              </button>
              {blocked && <span className="muted">{` ${blocked}`}</span>}
            </>
          )}
        </span>
      )}
    </div>
  );
});

/**
 * What floats under the strip at `x`, never past either end of it: the room left over is shared out either side,
 * so it sits at the left end, in the middle or at the right end as `x` does.
 */
function FloatLine({ x, widthPx, children }: { x: number; widthPx: number; children: ReactNode }) {
  const at = Math.min(widthPx, Math.max(0, x));
  return (
    <div className="float-line" style={{ gridTemplateColumns: `minmax(0, ${at}fr) auto minmax(0, ${widthPx - at}fr)` }}>
      {children}
    </div>
  );
}

const SPLIT_HERE_BLOCKED = "Move the playhead into this song to split it there.";

/** The selected song's floating bar, under the strip: Rename · Split here · Delete song. */
function SongBar({ data, index, view, widthPx, editor }: { data: AnalysisData; index: number; view: View; widthPx: number; editor: StripEditor }) {
  const s = data.songs[index];
  if (!s || !inView(s.start, s.end, view)) return null;
  const g = span(s.start, s.end, view, widthPx);
  const inSong = editor.playheadSong === index;
  const del = edits.deleteSong(data, index);
  const name = songName(s, index);
  return (
    <FloatLine x={g.left + g.width / 2} widthPx={widthPx}>
      <div
        className="popover song-bar"
        role="toolbar"
        aria-label={`${name} actions`}
        onPointerDown={(e) => e.stopPropagation()} // a click here is not a scrub
      >
        <button type="button" className="btn ghost" onClick={() => editor.onRename({ kind: "song", t: s.start })}>
          Rename
        </button>
        <button
          type="button"
          className="btn ghost"
          disabled={!inSong}
          title={inSong ? "Split this song at the playhead." : SPLIT_HERE_BLOCKED}
          onClick={() => {
            const e = edits.splitSong(data, editor.now());
            if (e) editor.onEdit(e);
          }}
        >
          Split here
        </button>
        <button
          type="button"
          className="btn ghost danger-text"
          disabled={!del}
          title={del ? `${name} joins ${index > 0 ? "the song before" : "the next song"}. You can undo this.` : "A set has at least one song."}
          onClick={() => del && editor.onEdit(del)}
        >
          Delete song
        </button>
      </div>
    </FloatLine>
  );
}

/**
 * Press-and-drag of a drop, a song start, a section edge or a music edge: 4 px before it starts,
 * snapped to downbeats (sections and music: any beat while ⌥ is held), the view pans near the
 * track's edges (faster further out), `Esc` cancels, release sends one edit.
 */
function useDrag(view: View, widthPx: number, editor: StripEditor | undefined, data: AnalysisData | null) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const report = useEdgeDrag();
  const live = useRef({ view, widthPx, editor, data, report });
  live.current = { view, widthPx, editor, data, report };
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const startDrag = useCallback((e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => {
    cleanup.current?.();
    const left = row.getBoundingClientRect().left;
    const x0 = e.clientX;
    let lastX = e.clientX;
    let alt = e.altKey;
    let active = false;
    let target: GridBeat | null = null;
    let raf = 0;
    const compute = () => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, lastX - left));
      const b = spec.target(xToTime(x, p.view, p.widthPx), alt);
      if (b && b.t !== target?.t) {
        target = b;
        setDrag({ kind: spec.kind, originT: spec.originT, to: b });
        p.editor?.onPreview(spec.preview(b.t));
        p.report(b.t);
      }
    };
    const edgePan = () => {
      raf = 0;
      const p = live.current;
      const x = lastX - left;
      const depth = x < EDGE_PAN_PX ? x - EDGE_PAN_PX : x > p.widthPx - EDGE_PAN_PX ? x - (p.widthPx - EDGE_PAN_PX) : 0;
      if (!depth || !p.data) return;
      const barS = 4 * beatPeriod(p.data.grid);
      p.editor?.onPan(Math.sign(depth) * barS * (1 + Math.abs(depth) / EDGE_PAN_PX)); // 1 bar per frame, faster further out
      raf = requestAnimationFrame(() => {
        compute();
        edgePan();
      });
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      if (raf) cancelAnimationFrame(raf);
      cleanup.current = null;
      if (!active) return;
      const ed = live.current.editor;
      ed?.onPreview(null);
      ed?.onDragActive(false);
      live.current.report(null);
      setDrag(null);
      if (commit && target && Math.abs(target.t - spec.originT) > 1e-6) ed?.onEdit(spec.commit(target));
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
      alt = ev.altKey;
      if (!active && Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) {
        active = true;
        live.current.editor?.onDragActive(true);
      }
      if (!active) return;
      compute();
      if (!raf) edgePan();
    };
    const up = () => finish(true);
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => {
      // ⌥ pressed or let go mid-drag: snap again (any beat / bar lines)
      if (ev.key === "Alt") {
        alt = ev.type === "keydown";
        if (active) compute();
        return;
      }
      if (ev.type !== "keydown" || ev.key !== "Escape" || !active) return;
      ev.preventDefault();
      ev.stopImmediatePropagation(); // Esc cancels the drag; the selection stays
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    cleanup.current = () => finish(false);
  }, []);

  return { drag, startDrag };
}

/** Drop lines through the master lane (visible drops only), under the playhead. */
export const DropLines = memo(function DropLines({ data, view, widthPx, dim }: { data: AnalysisData | null; view: View; widthPx: number; dim: boolean }) {
  if (!data || widthPx <= 0) return null;
  return (
    <>
      {data.drops.map((d) =>
        d.visible && inView(d.t, d.t, view) ? (
          <span key={d.t} className={`drop-line${dim ? " dim" : ""}`} style={{ left: `${timeToX(d.t, view, widthPx)}px` }} aria-hidden="true" />
        ) : null,
      )}
    </>
  );
});

interface HeadProps {
  state: MapState;
  /** POST /analysis; rejects with the error to show */
  onRerun: () => Promise<void>;
  /** disabled reason for Re-run (plain text), or null */
  rerunBlocked: string | null;
  /** a change that was refused or not saved (SaveNote) */
  saveState?: ReactNode;
  /** more ⋯ menu items (Task 9: Undo / Redo, Reset edits…, Free stem cache), before Re-run */
  menuItems?: UiMenuItem[];
  /** the ⋯ menu opened */
  onMenuOpen?: () => void;
  /** "{k} to check" as a button: select and seek to the next one (⇧N) */
  onCheckNext?: () => void;
  /** Off on Drops: its panel and its step already say how many are left. */
  countShown?: boolean;
}

/** Two head cells beside the strip: Songs (how many, the ⋯) and Sections (how many need checking, the save state). */
export function SongMapHead({ state, onRerun, rerunBlocked, saveState, menuItems, onMenuOpen, onCheckNext, countShown = true }: HeadProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRerun();
      setConfirming(false);
    } catch (e) {
      setError(describeError(e, "Couldn't start the music analysis. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const items: UiMenuItem[] = [
    ...(menuItems ?? []),
    {
      label: "Re-run analysis…",
      disabled: !!rerunBlocked,
      hint: rerunBlocked ?? undefined,
      onSelect: () => {
        setError(null);
        setConfirming(true);
      },
    },
  ];

  const ready = !!state.data && !state.dim;
  // anything but a finished, current map: a dot on Songs, its words in the tooltip (the row itself says it too)
  const idleHead = /^\d+ drops?$/.test(state.head ?? "");
  const words = [state.badge, idleHead ? null : state.head].filter(Boolean).join(" · ");
  const tone = state.phase === "failed" ? "failed" : state.badge ? "review" : state.live ? "running" : "offline";
  const checkWords = `${state.toCheck} to check`;

  return (
    <div className="song-map-head" data-testid="song-map-head">
      <TrackHead row="songs" icon="songMap" name="Songs" className="songs-head">
        {words && <HeadDot tone={tone} label={words} />}
        {ready && !words && state.data!.songs.length > 0 && (
          <span className="t-data" title={plural(state.data!.songs.length, "song")}>
            {state.data!.songs.length}
          </span>
        )}
        <MenuButton label="Song map actions" trigger="more" items={items} onOpen={onMenuOpen} />
      </TrackHead>
      <TrackHead row="sections" icon="drops" name="Sections" title={ready && idleHead ? state.head : undefined} className="sections-head">
        {ready && idleHead && <span className="sr-only">{state.head}</span>}
        {ready && countShown && state.toCheck > 0 &&
          (onCheckNext ? (
            <button type="button" className="check-next" aria-label={checkWords} title={`${state.toCheckWhat}. Go to the next one (⇧N).`} onClick={onCheckNext}>
              <span className="check-count">{state.toCheck}</span>
            </button>
          ) : (
            <span className="check-count" title={state.toCheckWhat}>
              {state.toCheck}
              <span className="sr-only"> to check</span>
            </span>
          ))}
        {saveState}
      </TrackHead>
      {confirming && (
        <ConfirmDialog
          title="Re-run music analysis?"
          confirmLabel="Re-run analysis"
          busyLabel="Starting…"
          tone="default"
          busy={busy}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirming(false)}
        >
          Takes about 3 minutes. You can keep working. Your edits are kept and re-applied to the new result.
        </ConfirmDialog>
      )}
    </div>
  );
}

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop, GridBeat } from "../api/types";
import {
  barNumbers,
  COPY,
  beatPeriod,
  barsIn,
  chipLayout,
  dropAccessibleName,
  fitLabel,
  fmtTime,
  hiddenPossible,
  hitTest,
  kindWord,
  needsCheck,
  partLabel,
  partShortLabel,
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
import {
  boundaryDragTarget,
  DRAG_THRESHOLD_PX,
  dragReadout,
  downbeatTicks,
  dropDragTarget,
  EDGE_PAN_PX,
  edits,
  PAUSED,
  type Edit,
  type Optimistic,
} from "../lib/songMapEdit";
import ConfirmDialog from "./ConfirmDialog";
import { ContextMenu, itemMenu, type EditCtx, type MenuItem } from "./SongMapActions";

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
}

interface DragState {
  kind: "drop" | "boundary";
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
}

interface RowEdit {
  /** edits allowed (an editor and not read-only) */
  editable: boolean;
  startDrag: (e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => void;
  drag: DragState | null;
  openMenu: (e: ReactMouseEvent, items: MenuItem[]) => void;
  editor?: StripEditor;
  ctx: EditCtx | null;
  /** after a keyboard promote: the time of the drop flag that takes focus */
  focusDropAt: { current: number | null };
}

interface DragSpec {
  kind: DragState["kind"];
  originT: number;
  target: (t: number) => GridBeat | null;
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

const selectedDrop = (sel: Resolved | null, d: EffectiveDrop) => (sel?.kind === "drop" || sel?.kind === "possible") && sel.drop === d;

/** Songs row: one block per song, a boundary hit zone at each song start after the first. */
function SongsRow({ data, view, widthPx, selection, onSelect, edit }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "onSelect">) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || widthPx <= 0) return;
    const row = e.currentTarget;
    const x = e.clientX - row.getBoundingClientRect().left;
    const index = data.songs.findIndex((s, i) => i > 0 && Math.abs(timeToX(s.start, view, widthPx) - x) <= 12);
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
  return (
    <div className="tl-songs" data-testid="songs-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {edit.drag?.kind === "boundary" && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
      {data.songs.map((s, i) => {
        // in time order: the boundary at a song's start comes before the song (it sits above it by z-index)
        const bar = i > 0 ? barsIn(data.grid, s.start, s.end)?.[0] : undefined;
        const boundaryOn = selection?.kind === "boundary" && selection.index === i;
        const boundary =
          i > 0 && inView(s.start, s.start, view) ? (
            <button
              key={`b${s.start}`}
              type="button"
              className={`song-boundary${boundaryOn ? " selected" : ""}`}
              style={{ left: `${timeToX(s.start, view, widthPx)}px` }}
              aria-label={`Song boundary between ${songName(data.songs[i - 1], i - 1)} and ${songName(s, i)}${bar ? `, bar ${bar}` : ""}.`}
              aria-current={boundaryOn || undefined}
              onClick={(e) => e.detail === 0 && onSelect({ kind: "boundary", t: s.start }, s.start)}
            />
          ) : null;
        if (!inView(s.start, s.end, view)) return boundary;
        const g = span(s.start, s.end, view, widthPx);
        const name = songName(s, i);
        const bpm = songBpmText(data.grid, s);
        const shown = fitLabel(g.width, [bpm ? `${name} · ${bpm}` : name, name]);
        const current = selection?.kind === "song" && selection.song === s;
        return [
          boundary,
          <button
            key={`${s.start}`}
            type="button"
            className={`song${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
            style={{ left: `${g.left}px`, width: `${g.width}px` }}
            title={`${name}${bpm ? ` · ${bpm}` : ""}`}
            aria-label={`${name}${bpm ? `, ${bpm}` : ""}, ${fmtTime(s.start)} to ${fmtTime(s.end)}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "song", t: s.start }, s.start)}
            onDoubleClick={() => edit.editor?.onRename({ kind: "song", t: s.start })}
          >
            {shown && <span className="song-name">{name}</span>}
            {shown && shown !== name && <span className="mono muted song-bpm">{` · ${bpm}`}</span>}
          </button>,
        ];
      })}
    </div>
  );
}

/** Parts row: parts, grid spans, possible drops and drops in time order (stacked by z-index), bar numbers. */
function PartsRow({ data, view, widthPx, selection, rawSelection, onSelect, edit }: { data: AnalysisData; edit: RowEdit } & Pick<StripProps, "view" | "widthPx" | "selection" | "rawSelection" | "onSelect">) {
  const markers = useMemo(() => data.drops.map((d) => ({ kind: d.visible ? ("drop" as const) : ("possible" as const), t: d.t, drop: d })), [data.drops]);
  const songOf = (p: AnalysisData["parts"][number]) => {
    const s = partSong(data, p);
    return s ? songName(s.song, s.index) : "";
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || widthPx <= 0) return;
    const row = e.currentTarget;
    const box = row.getBoundingClientRect();
    const x = e.clientX - box.left;
    const m = hitTest(markers, x, view, widthPx);
    if (m) {
      e.preventDefault();
      e.stopPropagation(); // pointer down on a drop never starts a scrub
      const d = m.drop;
      // the possible drop's head promotes it in one click; the dashed line below it selects
      if (m.kind === "possible" && edit.editable && edit.editor && e.clientY - box.top < HEAD_PX && !hiddenPossible(d, data.drops, view, widthPx)) {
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
    const t = xToTime(x, view, widthPx);
    const p = data.parts.find((q) => t >= q.start && t < q.end);
    const item = m ? ({ kind: m.kind, drop: m.drop } as const) : p ? ({ kind: "part", part: p } as const) : null;
    if (!item) return;
    edit.openMenu(e, itemMenu(item, edit.ctx));
  };

  const inRange = (p: AnalysisData["parts"][number]) =>
    (selection?.kind === "part" && selection.part === p) || (selection?.kind === "range" && selection.parts.includes(p));

  // one list in time order (tab order follows time; stacking comes from z-index), ties by layer
  const items: { t: number; layer: number; node: ReactNode }[] = [];
  for (const p of data.parts) {
    if (!inView(p.start, p.end, view)) continue;
    const g = span(p.start, p.end, view, widthPx);
    const label = fitLabel(g.width, [partLabel(p), partShortLabel(p)]);
    const bars = barsIn(data.grid, p.start, p.end);
    const song = songOf(p);
    const current = inRange(p);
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
          aria-label={`${p.name ? `${p.name}, ` : ""}${kindWord(p.kind)}${song ? `, ${song}` : ""}${bars ? `, bars ${bars[0]} to ${bars[1]}` : ""}.`}
          aria-current={current || undefined}
          onClick={(e) => e.detail === 0 && onSelect({ kind: "part", t: p.start }, p.start)}
        >
          {label && <span className="part-label">{label}</span>}
        </button>
      ),
    });
  }
  const chips = chipLayout(data.grid, view, widthPx);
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
    if (!inView(d.t, d.t, view) || (!d.visible && hiddenPossible(d, data.drops, view, widthPx))) continue;
    const current = selectedDrop(selection, d);
    const name = `${dropAccessibleName(data, d)}${!d.visible && edit.editable ? " Make it a drop." : ""}`;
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
            <span className="wi warn" aria-hidden="true">
              ▲
            </span>
          )}
        </button>
      ) : (
        <button
          key={`q${d.t}`}
          type="button"
          className={`drop-flag possible${current ? " selected" : ""}`}
          style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
          title={name}
          data-t={d.t}
          aria-label={name}
          aria-current={current || undefined}
          onClick={(e) => {
            if (e.detail !== 0) return;
            // the head is a promote button; without edits it selects
            if (edit.editable && edit.editor) {
              edit.focusDropAt.current = d.t; // focus follows to the new drop flag
              edit.editor.onEdit(edits.promote(data, d));
            }
            else onSelect({ kind: "possible", t: d.t }, d.t);
          }}
        >
          <span className="drop-head" aria-hidden="true">
            <span className="flag" />+
          </span>
        </button>
      ),
    });
  }
  items.sort((x, y) => x.t - y.t || x.layer - y.layer);

  return (
    <div className="tl-parts" data-testid="parts-row" onPointerDown={onPointerDown} onContextMenu={onContextMenu}>
      {edit.drag && downbeatTicks(data.grid, view, widthPx).map((x) => <span key={`k${x}`} className="downbeat-tick" style={{ left: `${x}px` }} aria-hidden="true" />)}
      {edit.drag?.kind === "drop" && <span className="drag-origin" style={{ left: `${timeToX(edit.drag.originT, view, widthPx)}px` }} aria-hidden="true" />}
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
  const focusDropAt = useRef<number | null>(null);
  useEffect(() => {
    const t = focusDropAt.current;
    if (t === null) return;
    const el = document.querySelector<HTMLElement>(`.song-map .drop-flag:not(.possible)[data-t="${t}"]`);
    if (el) {
      focusDropAt.current = null;
      el.focus();
    }
  });
  const ctx = useMemo<EditCtx | null>(
    () =>
      editor && data
        ? { data, readOnly: state.readOnly || noBeats, blockedText: noBeats ? COPY.noBeats : PAUSED, onEdit: editor.onEdit, onPlayFrom: editor.onPlayFrom, onRename: editor.onRename, playheadSong: editor.playheadSong, now: editor.now }
        : null,
    [editor, data, state.readOnly, noBeats],
  );
  const rowEdit: RowEdit = {
    focusDropAt,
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
      {drag && readout && (
        <div className="popover drag-readout" role="status" style={{ left: `${timeToX(drag.to.t, view, widthPx)}px` }}>
          <span className="mono">{readout.line1}</span>
          {readout.line2 && <span>{readout.line2}</span>}
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} readOnly={!!ctx?.readOnly} reason={ctx?.blockedText ?? PAUSED} onClose={closeMenu} />}
      {state.note && (
        <span className="lane-note" id={noteId}>
          {state.note.text}
          {action && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" disabled={!!blocked} onClick={action === "reload" ? onReload : onRerun}>
                {action === "rerun" ? "Re-run analysis" : "Retry"}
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
 * Press-and-drag of a drop or a song start: 4 px before it starts, snapped to downbeats, the view
 * pans near the track's edges (faster further out), `Esc` cancels, release sends one edit.
 */
function useDrag(view: View, widthPx: number, editor: StripEditor | undefined, data: AnalysisData | null) {
  const [drag, setDrag] = useState<DragState | null>(null);
  const live = useRef({ view, widthPx, editor, data });
  live.current = { view, widthPx, editor, data };
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  const startDrag = useCallback((e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => {
    cleanup.current?.();
    const left = row.getBoundingClientRect().left;
    const x0 = e.clientX;
    let lastX = e.clientX;
    let active = false;
    let target: GridBeat | null = null;
    let raf = 0;
    const compute = () => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, lastX - left));
      const b = spec.target(xToTime(x, p.view, p.widthPx));
      if (b && b.t !== target?.t) {
        target = b;
        setDrag({ kind: spec.kind, originT: spec.originT, to: b });
        p.editor?.onPreview(spec.preview(b.t));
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
      if (raf) cancelAnimationFrame(raf);
      cleanup.current = null;
      if (!active) return;
      const ed = live.current.editor;
      ed?.onPreview(null);
      ed?.onDragActive(false);
      setDrag(null);
      if (commit && target && Math.abs(target.t - spec.originT) > 1e-6) ed?.onEdit(spec.commit(target));
    };
    const move = (ev: PointerEvent) => {
      lastX = ev.clientX;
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
      if (ev.key !== "Escape" || !active) return;
      ev.preventDefault();
      ev.stopImmediatePropagation(); // Esc cancels the drag; the selection stays
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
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
  /** line 3 after "{k} to check": the save state (Task 9) */
  saveState?: ReactNode;
  /** more ⋯ menu items (Task 9: Undo / Redo, Reset edits…, Free stem cache) */
  menuItems?: (close: () => void) => ReactNode;
}

/** Head cell beside the strip: title and ⋯ menu, analysis status, "{k} to check". */
export function SongMapHead({ state, onRerun, rerunBlocked, saveState, menuItems }: HeadProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const reasonId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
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

  return (
    <div className="tl-head song-map-head" data-testid="song-map-head">
      <div className="song-map-title">
        <span className="strong grow">Song map</span>
        <div className="menu-wrap" ref={wrap}>
          <button
            ref={btn}
            type="button"
            className="btn ghost icon-btn"
            aria-label="Song map actions"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            ⋯
          </button>
          {open && (
            <div className="menu" role="menu">
              {menuItems?.(close)}
              <button
                type="button"
                role="menuitem"
                className="btn ghost"
                autoFocus
                disabled={!!rerunBlocked}
                aria-describedby={rerunBlocked ? reasonId : undefined}
                onClick={() => {
                  close();
                  setError(null);
                  setConfirming(true);
                }}
              >
                Re-run analysis…
              </button>
              {rerunBlocked && (
                <span id={reasonId} role="none" className="menu-note">
                  {rerunBlocked}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="lane-head-note clamp">
        {state.badge && <span className="badge review">{state.badge}</span>}
        {state.badge && state.head && " · "}
        {state.head}
      </div>
      <div className="lane-head-note clamp">
        {state.data && !state.dim && state.toCheck > 0 && `${state.toCheck} to check`}
        {saveState}
      </div>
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

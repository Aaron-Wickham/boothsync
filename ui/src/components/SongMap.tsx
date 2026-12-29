import { useEdgeDrag } from "../lib/edgeDrag";
import { plural } from "../lib/editPanel";
import { HeadDot, TrackHead } from "./TrackHead";
import { useWindowDrag } from "./useWindowDrag";
import { memo, useCallback, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AnalysisData, GridBeat } from "../api/types";
import { COPY, beatPeriod, songName, type MapState } from "../lib/songMap";
import { timeToX, xToTime, type View } from "../lib/timeline";
import { describeError } from "../lib/errors";
import { DRAG_THRESHOLD_PX, dragReadout, EDGE_PAN_PX, edits, PAUSED } from "../lib/songMapEdit";
import ConfirmDialog from "./ConfirmDialog";
import { ContextMenu, type EditCtx, type MenuItem } from "./SongMapActions";
import { MenuButton, type MenuItem as UiMenuItem } from "../ui/Menu";
import { inView, span, type DragSpec, type DragState, type RowEdit, type StripEditor, type StripProps } from "./strip/rows";
import { SongsRow } from "./strip/SongsRow";
import { PartsRow } from "./strip/PartsRow";

export type { StripEditor } from "./strip/rows";


export type { SelectFn } from "../lib/songMap";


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
          {/* an empty row says it is empty, unless the note over both rows already says why */}
          {!state.note && !data.songs.length && <span className="lane-note songs-none">No songs found</span>}
          {!state.note && !data.parts.length && <span className="lane-note parts-none">No sections found</span>}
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
  const start = useWindowDrag();

  const startDrag = useCallback((e: ReactPointerEvent<HTMLElement>, row: HTMLElement, spec: DragSpec) => {
    const left = row.getBoundingClientRect().left;
    const x0 = e.clientX;
    let lastX = e.clientX;
    let alt = e.altKey;
    let active = false;
    let target: GridBeat | null = null;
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
    // ⌥ pressed or let go mid-drag: snap again (any beat / bar lines)
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Alt") return;
      alt = ev.type === "keydown";
      if (active) compute();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    start({
      pointerId: e.pointerId,
      move: (ev) => {
        if (ev.clientX !== lastX) alt = ev.altKey; // asked again by a pan, the pointer still: ⌥ is as the keys left it
        lastX = ev.clientX;
        if (!active && Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) {
          active = true;
          live.current.editor?.onDragActive(true);
        }
        if (active) compute();
      },
      pan: (_, dt) => {
        const p = live.current;
        const x = lastX - left;
        const depth = x < EDGE_PAN_PX ? x - EDGE_PAN_PX : x > p.widthPx - EDGE_PAN_PX ? x - (p.widthPx - EDGE_PAN_PX) : 0;
        if (!active || !depth || !p.data) return false;
        // a bar every 1/60 s, faster further out
        p.editor?.onPan(Math.sign(depth) * 4 * beatPeriod(p.data.grid) * dt * 60 * (1 + Math.abs(depth) / EDGE_PAN_PX));
        return true;
      },
      end: (cancelled) => {
        window.removeEventListener("keydown", key, true);
        window.removeEventListener("keyup", key, true);
        if (!active) return;
        const ed = live.current.editor;
        ed?.onPreview(null);
        ed?.onDragActive(false);
        live.current.report(null, cancelled);
        setDrag(null);
        if (!cancelled && target && Math.abs(target.t - spec.originT) > 1e-6) ed?.onEdit(spec.commit(target));
      },
    });
  }, [start]);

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

import { memo, useCallback, useId, useMemo, useState } from "react";
import type { AnalysisData } from "../api/types";
import { COPY } from "../lib/songMap";
import { timeToX, type View } from "../lib/timeline";
import { dragReadout, PAUSED } from "../lib/songMapEdit";
import { ContextMenu, type EditCtx, type MenuItem } from "./SongMapActions";
import { inView, type RowEdit, type StripProps } from "./strip/rows";
import { SongsRow } from "./strip/SongsRow";
import { PartsRow } from "./strip/PartsRow";
import { useDrag } from "./strip/useDrag";
import { FloatLine, SongBar } from "./strip/SongBar";

export { SongMapHead } from "./SongMapHead";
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



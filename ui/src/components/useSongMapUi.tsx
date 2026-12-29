import { useCallback, useMemo, useState, type ReactNode } from "react";
import { COPY, editCount, type Resolved } from "../lib/songMap";
import { PAUSED } from "../lib/songMapEdit";
import type { ClipUi } from "../lib/useClipBank";
import type { SongMapEditing } from "../lib/useSongMapEditing";
import type { StripEditor } from "./SongMap";
import { ItemActions, itemMenu, PanelMenu, ResetEditsDialog, SaveNote, useHeadMenuItems, type EditCtx } from "./SongMapActions";
import type { MenuItem } from "../ui/Menu";

interface Screen {
  /** a drag started / ended (the screen suspends auto-follow) */
  onDragActive: (on: boolean) => void;
  /** pan the view by dt seconds */
  onPan: (dt: number) => void;
  /** the playhead now */
  now: () => number;
  /** engine lost */
  engineLost: boolean;
  /** the clip bank (Add as clip in the drop menu and the panel) */
  clip?: ClipUi;
  /** the one undo history (song map, edit and clips): replaces the song map's own Undo / Redo in the ⋯ menu */
  history?: { undoLabel: string | null; redoLabel: string | null; undo: () => void; redo: () => void };
  /** off the Drops step: the panel's Make it a drop is not accent (the step has its own) */
  quiet?: boolean;
}

export interface SongMapUi {
  stripEditor: StripEditor;
  /** beside the Sections head: a change that was refused or not saved */
  saveNote: ReactNode;
  /** head ⋯ menu items, and what to do when the menu opens */
  headMenu: { items: MenuItem[]; onOpen: () => void };
  /** TimelineSide's renderActions / editsAction / headerMenu */
  renderActions: (item: Resolved) => ReactNode;
  editsAction: ReactNode;
  headerMenu: ReactNode;
  /** the Reset dialog, when open */
  dialog: ReactNode;
}

/** The song map's edit controls for the Timeline: strip editor, head line and menu, panel actions, Reset dialog. */
export function useSongMapUi(map: SongMapEditing, screen: Screen): SongMapUi {
  const { ms } = map;
  const data = ms.data;
  const { onDragActive, onPan, now, engineLost, history, clip, quiet } = screen;
  const [resetOpen, setResetOpen] = useState(false);
  const openReset = useCallback(() => setResetOpen(true), []);

  const stripEditor = useMemo<StripEditor>(
    () => ({ onEdit: map.edit, onPreview: map.setPreview, onDragActive, onPan, onPlayFrom: map.playFrom, onRename: map.rename, playheadSong: map.playheadSong, now, clip }),
    [map.edit, map.setPreview, onDragActive, onPan, map.playFrom, map.rename, map.playheadSong, now, clip],
  );
  const ctx = useMemo<EditCtx | null>(
    () => (data ? { data, readOnly: ms.readOnly || ms.noBeats, blockedText: ms.noBeats ? COPY.noBeats : PAUSED, onEdit: map.edit, onPlayFrom: map.playFrom, onRename: map.rename, playheadSong: map.playheadSong, now, clip, quiet } : null),
    [data, ms.readOnly, ms.noBeats, map.edit, map.playFrom, map.rename, map.playheadSong, now, clip, quiet],
  );
  const focus = useMemo(() => ({ token: map.renameToken, consumed: map.renameConsumed }), [map.renameToken, map.renameConsumed]);
  const renderActions = useCallback((item: Resolved) => (ctx ? <ItemActions item={item} c={ctx} focus={focus} /> : null), [ctx, focus]);
  const editsAction = useMemo(
    () => (
      <button type="button" className="btn ghost" disabled={ms.readOnly} onClick={openReset}>
        Reset edits…
      </button>
    ),
    [ms.readOnly, openReset],
  );
  const headerMenu = useMemo(
    () => {
      if (!ctx || !map.resolved) return null;
      // a lone verb is already a button in the panel (Make it a drop, Merge songs): no menu of one beside it
      const items = itemMenu(map.resolved, ctx);
      return items.length > 1 ? <PanelMenu items={items} readOnly={ctx.readOnly} reason={ctx.blockedText} /> : null;
    },
    [ctx, map.resolved],
  );
  const q = map.edits;
  const saveNote = <SaveNote save={q.save} onRetry={q.retry} onDiscard={q.discard} />;
  const headMenu = useHeadMenuItems({
    undoLabel: history ? history.undoLabel : q.undoLabel,
    redoLabel: history ? history.redoLabel : q.redoLabel,
    onUndo: history ? history.undo : q.undo,
    onRedo: history ? history.redo : q.redo,
    canReset: !!data && editCount(data.overrides) > 0,
    onReset: openReset,
    onFreeStems: map.freeStems,
    readOnly: ms.readOnly || !data,
    stemsBlocked: ms.live ? COPY.rerunRunning : engineLost ? COPY.engineLost : null,
  });
  const dialog = resetOpen && data ? <ResetEditsDialog data={data} onEdit={map.edit} onClose={() => setResetOpen(false)} /> : null;
  return { stripEditor, saveNote, headMenu, renderActions, editsAction, headerMenu, dialog };
}

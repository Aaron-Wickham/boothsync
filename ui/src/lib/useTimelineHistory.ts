/**
 * One Undo and one Redo over everything the timeline changes: the song map, the set's cuts, each clip's own, the clip bank,
 * the framing, the export and the settings, newest first.
 */
import { useEffect, useMemo, useRef } from "react";
import { freshChange, redoSide, undoSide } from "./history";
import { ENGINE_DOWN } from "./clipBank";
import type { ExportHook } from "./useExport";
import type { FramingHook } from "./useFraming";
import type { SettingHistory } from "./settingSteps";
import type { EditActions } from "./useEditActions";
import type { SongMapEditing } from "./useSongMapEditing";
import type { TimelinePlayback } from "./useTimelinePlayback";

interface Inputs {
  map: SongMapEditing;
  exportHook: ExportHook;
  framing: FramingHook;
  settings: SettingHistory;
  /** the verbs of the set's cuts and of the open clip's: why each can't change now */
  setActions: EditActions;
  clipActions: EditActions;
  readOnly: boolean;
  playback: TimelinePlayback;
}

export function useTimelineHistory({ map, exportHook, framing, settings, setActions, clipActions, readOnly, playback }: Inputs) {
  const { clipEdit, clipOpen, clipsHook, openClipId, setEdit, speak } = playback;
  // every clip's edit is one side of the history: the open one's steps and the closed ones' kept steps; undo takes
  // the newest of their tops, redo the oldest
  const bankIds = new Set(clipsHook.clips.map((c) => c.id));
  const clipTops = [
    ...(openClipId && clipOpen ? [{ clipId: openClipId, undoAt: clipEdit.undoAt, redoAt: clipEdit.redoAt, undoLabel: clipEdit.undoLabel, redoLabel: clipEdit.redoLabel }] : []),
    ...clipEdit.parked.filter((p) => bankIds.has(p.clipId)),
  ];
  const ceUndoTop = clipTops.reduce<(typeof clipTops)[number] | null>((a, b) => (b.undoAt !== null && (a === null || b.undoAt > a.undoAt!) ? b : a), null);
  const ceRedoTop = clipTops.reduce<(typeof clipTops)[number] | null>((a, b) => (b.redoAt !== null && (a === null || b.redoAt < a.redoAt!) ? b : a), null);
  const tops = {
    mapUndo: map.edits.undoAt, mapRedo: map.edits.redoAt, editUndo: setEdit.undoAt, editRedo: setEdit.redoAt, clipsUndo: clipsHook.undoAt, clipsRedo: clipsHook.redoAt,
    exportUndo: exportHook.tops.undoAt, exportRedo: exportHook.tops.redoAt, clipEditUndo: ceUndoTop?.undoAt ?? null, clipEditRedo: ceRedoTop?.redoAt ?? null,
    framingUndo: clipOpen ? framing.undoAt : null, framingRedo: clipOpen ? framing.redoAt : null,
    settingsUndo: settings.undoAt, settingsRedo: settings.redoAt,
  };
  const uSide = undoSide(tops);
  const rSide = redoSide(tops);
  const stepEdit = (dir: "undo" | "redo") => {
    if (setActions.blocked) return speak(setActions.blocked);
    const label = dir === "undo" ? setEdit.undoLabel : setEdit.redoLabel;
    void (dir === "undo" ? setEdit.undo() : setEdit.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepClipEdit = (dir: "undo" | "redo") => {
    const top = dir === "undo" ? ceUndoTop : ceRedoTop;
    if (!top) return;
    const label = dir === "undo" ? top.undoLabel : top.redoLabel;
    const said = (ok: boolean) => {
      if (!ok) return;
      speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`);
      void clipsHook.refetch(); // a restore can move the clip's span: the bank's row follows
    };
    if (top.clipId !== (clipOpen ? openClipId : null)) {
      // a closed clip's step goes through that clip's own edit routes
      if (readOnly) return speak(ENGINE_DOWN);
      const name = clipsHook.clips.find((c) => c.id === top.clipId)?.name;
      return void clipEdit.stepParked(top.clipId, dir).then((ok) => {
        if (ok === "half")
          return speak(`${dir === "undo" ? "Undid" : "Redid"} only half of “${label ?? "the last change"}”${name ? ` in “${name}”` : ""}: Motion changed, the cuts may not have. Open the clip and try again.`);
        if (ok) {
          speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}${name ? ` in “${name}”` : ""}.`);
          return void clipsHook.refetch();
        }
        speak(`Couldn't ${dir} “${label ?? "the last change"}”${name ? ` in “${name}”` : ""}. Open the clip and try again.`);
      });
    }
    if (clipActions.blocked) return speak(clipActions.blocked);
    void (dir === "undo" ? clipEdit.undo() : clipEdit.redo()).then(said);
  };
  const stepFraming = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? framing.undoLabel : framing.redoLabel;
    void (dir === "undo" ? framing.undo() : framing.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepClips = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? clipsHook.undoLabel : clipsHook.redoLabel;
    void (dir === "undo" ? clipsHook.undo() : clipsHook.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepExport = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? exportHook.tops.undoLabel : exportHook.tops.redoLabel;
    void (dir === "undo" ? exportHook.undo() : exportHook.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const stepSettings = (dir: "undo" | "redo") => {
    if (readOnly) return speak(ENGINE_DOWN);
    const label = dir === "undo" ? settings.undoLabel : settings.redoLabel;
    void (dir === "undo" ? settings.undo() : settings.redo()).then((ok) => ok && speak(`${dir === "undo" ? "Undid" : "Redid"}: ${label}.`));
  };
  const histFns = useRef({ undo: () => {}, redo: () => {} });
  const steppers = { edit: stepEdit, clipEdit: stepClipEdit, framing: stepFraming, clips: stepClips, export: stepExport, settings: stepSettings, map: (dir: "undo" | "redo") => void (dir === "undo" ? map.edits.undo() : map.edits.redo()) };
  histFns.current = {
    undo: () => uSide && steppers[uSide]("undo"),
    redo: () => rSide && steppers[rSide]("redo"),
  };
  const labels = {
    edit: [setEdit.undoLabel, setEdit.redoLabel], clipEdit: [ceUndoTop?.undoLabel ?? null, ceRedoTop?.redoLabel ?? null], framing: [framing.undoLabel, framing.redoLabel],
    clips: [clipsHook.undoLabel, clipsHook.redoLabel], export: [exportHook.tops.undoLabel, exportHook.tops.redoLabel], settings: [settings.undoLabel, settings.redoLabel], map: [map.edits.undoLabel, map.edits.redoLabel],
  };
  const undoLabel = uSide ? labels[uSide][0] : null;
  const redoLabel = rSide ? labels[rSide][1] : null;
  // stable: the panels re-render for a change of step, not for a frame of playback
  const history = useMemo(() => ({ undoLabel, redoLabel, undo: () => histFns.current.undo(), redo: () => histFns.current.redo() }), [undoLabel, redoLabel]);
  // a fresh change in one hook ends the other's redo line (one history, one redo line)
  const seenMax = useRef(0);
  const { undoAt: mUndo, redoAt: mRedo } = map.edits;
  const { undoAt: eUndo, redoAt: eRedo, clearRedo: clearEditRedo } = setEdit;
  const ceUndo = ceUndoTop?.undoAt ?? null;
  const ceRedo = ceRedoTop?.redoAt ?? null;
  const clearClipEditRedo = clipEdit.clearRedo;
  const fUndo = clipOpen ? framing.undoAt : null;
  const fRedo = clipOpen ? framing.redoAt : null;
  const clearFramingRedo = framing.clearRedo;
  const clearMapRedo = map.edits.clearRedo;
  const { undoAt: cUndo, redoAt: cRedo, clearRedo: clearClipsRedo } = clipsHook;
  const { undoAt: xUndo, redoAt: xRedo } = exportHook.tops;
  const clearExportRedo = exportHook.clearRedo;
  const { undoAt: sUndo, redoAt: sRedo, clearRedo: clearSettingsRedo } = settings;
  useEffect(() => {
    const f = freshChange(
      { mapUndo: mUndo, mapRedo: mRedo, editUndo: eUndo, editRedo: eRedo, clipsUndo: cUndo, clipsRedo: cRedo, exportUndo: xUndo, exportRedo: xRedo, clipEditUndo: ceUndo, clipEditRedo: ceRedo, framingUndo: fUndo, framingRedo: fRedo, settingsUndo: sUndo, settingsRedo: sRedo },
      seenMax.current,
    );
    seenMax.current = f.seenMax;
    if (f.clearEditRedo) clearEditRedo();
    if (f.clearMapRedo) clearMapRedo();
    if (f.clearClipsRedo) clearClipsRedo();
    if (f.clearExportRedo) clearExportRedo();
    if (f.clearClipEditRedo) clearClipEditRedo();
    if (f.clearFramingRedo) clearFramingRedo();
    if (f.clearSettingsRedo) clearSettingsRedo();
  }, [mUndo, mRedo, eUndo, eRedo, cUndo, cRedo, xUndo, xRedo, ceUndo, ceRedo, fUndo, fRedo, sUndo, sRedo, clearEditRedo, clearMapRedo, clearClipsRedo, clearExportRedo, clearClipEditRedo, clearFramingRedo, clearSettingsRedo]);
  return history;
}

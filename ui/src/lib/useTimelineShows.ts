import { useMenuHandler, useMenuState } from "./appMenu";
import { useMemo, useState } from "react";
import { openSuggestions } from "./dropsWalk";
import type { VideoView } from "../components/Transport";
import { shownRoom } from "./roomSound";
import { placedSounds } from "./useRoomSound";
import type { EditSelection } from "./editSelection";
import type { Project } from "../api/types";
import type { ExportHook } from "./useExport";
import type { SongMapEditing } from "./useSongMapEditing";
import type { EditKeys } from "./useTimelineKeys";

interface Inputs {
  project: Project;
  map: SongMapEditing;
  exportView: ExportHook["view"];
  hasEdit: boolean;
  editSel: EditSelection | null;
  videoView: VideoView;
  /** Effects in preview */
  effects: boolean;
  history: EditKeys["history"];
}

/** What the View menu shows and hides, told to the Mac's menu bar with what is open and picked here. */
export function useTimelineShows({ project, map, exportView, hasEdit, editSel, videoView, effects, history }: Inputs) {
  const mapData = map.ms.data;
  // Show suggested drops / Show beat warnings (transport): what the Songs & sections row draws
  // off by default (parent spec §5.3): the Maybe list is where suggested drops are checked
  const [showSuggested, setShowSuggested] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  // the same count as the Drops panel's "Suggestions · {n} left" (audit U12: one source, lib/dropsWalk)
  const suggested = useMemo(() => (mapData ? openSuggestions(mapData).length : 0), [mapData]);
  // the room sound: its row under the music, and hearing it as the set plays (off until asked for)
  const room = shownRoom(project, exportView);
  const roomSounds = useMemo(() => placedSounds(project, room), [project, room]);
  const [hearRoom, setHearRoom] = useState(false);
  const shows = { suggested, showSuggested, onSuggested: setShowSuggested, showWarnings, onWarnings: setShowWarnings };
  // the desktop app's menu bar: what's open and selected here, and the actions only this screen has
  const typing = () => {
    const a = document.activeElement as HTMLElement | null;
    return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable);
  };
  useMenuState("timeline", {
    hasEdit,
    selection: editSel ? "cut" : (map.resolved?.kind ?? null),
    undoLabel: history.undoLabel,
    redoLabel: history.redoLabel,
    showSuggested,
    showWarnings,
    program: hasEdit && videoView === "program",
    effects,
  });
  useMenuHandler("edit.undo", () => (typing() ? void document.execCommand("undo") : history.undoLabel ? history.undo() : undefined));
  useMenuHandler("edit.redo", () => (typing() ? void document.execCommand("redo") : history.redoLabel ? history.redo() : undefined));
  useMenuHandler("view.suggested", () => setShowSuggested((v) => !v));
  useMenuHandler("view.warnings", () => setShowWarnings((v) => !v));

  return { shows, showSuggested, showWarnings, room, roomSounds, hearRoom, setHearRoom };
}

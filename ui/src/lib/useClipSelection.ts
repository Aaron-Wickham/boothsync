import { useCallback, useRef, useState } from "react";
import { rangeSelection, type EditSelection } from "./editSelection";
import { useClipBank } from "./useClipBank";
import type { Selection } from "./songMap";
import type { NavigateFunction } from "react-router-dom";
import type { Clip, Shot } from "../api/types";
import type { SongMapEditing } from "./useSongMapEditing";
import type { TimelinePlayback } from "./useTimelinePlayback";

interface Inputs {
  projectId: string;
  map: SongMapEditing;
  /** the cuts on screen, and what is picked in them */
  shots: Shot[];
  hasEdit: boolean;
  editSel: EditSelection | null;
  selectShots: (sel: EditSelection | null) => void;
  readOnly: boolean;
  frame: number;
  navigate: NavigateFunction;
  goClips: (clips: boolean) => void;
  playback: TimelinePlayback;
}

/** The clip bank beside the timeline: the clip whose span is picked, going to one, and which card takes the focus. */
export function useClipSelection({ projectId, map, shots, hasEdit, editSel, selectShots, readOnly, frame, navigate, goClips, playback }: Inputs) {
  const { clipsHook, seekTo, speak } = playback;
  const { setSelection } = map;
  const mapData = map.ms.data;
  const [clipFocus, setClipFocus] = useState<{ id: string | null; token: number }>({ id: null, token: 0 });
  /** the clip whose span the panel shows: valid while the selection is the one it was made with */
  const [curClip, setCurClip] = useState<{ id: string; e: EditSelection | null; m: Selection | null } | null>(null);
  const clipLive = useRef({ shots, hasEdit, editSel, mapSel: map.selection });
  clipLive.current = { shots, hasEdit, editSel, mapSel: map.selection };
  const curValid = !!curClip && curClip.e === editSel && curClip.m === map.selection;
  /**
   * Focus to move once a step is shown (a step change renders a beat later than the key or click that asked for it):
   * `clip` a row of the Clips list (null: the first), absent: into the panel ⇧C showed.
   */
  const [pendingFocus, setPendingFocus] = useState<{ clips: boolean; clip?: string | null } | null>(null);
  const showClip = useCallback(
    (id: string) => {
      goClips(true);
      setPendingFocus({ clips: true, clip: id });
    },
    [goClips],
  );
  const clipBank = useClipBank({
    clips: clipsHook,
    data: mapData ?? null,
    frame,
    engineLost: readOnly,
    speak,
    onRow: (id) => setCurClip({ id, e: clipLive.current.editSel, m: clipLive.current.mapSel }),
    show: showClip,
    currentId: curValid ? curClip.id : null,
  });
  const clipUi = clipBank.ui;
  /** Jump to: the playhead to the clip's start, and its span selected (whole shots on the EDIT lane when there is an edit; else the covering parts) */
  const jumpToClip = useCallback(
    (c: Clip) => {
      seekTo(c.start);
      const k = clipLive.current;
      const first = k.shots[0];
      const last = k.shots[k.shots.length - 1];
      if (k.hasEdit && first && c.end > first.start && c.start < last.end) {
        const sel = rangeSelection(k.shots, c.start, Math.max(c.start, c.end - 1e-3));
        selectShots(sel);
        setCurClip({ id: c.id, e: sel, m: null });
      } else if (!k.hasEdit) {
        const sel: Selection = { kind: "range", t: c.start, t2: Math.max(c.start, c.end - 1e-3) };
        setSelection(sel);
        setCurClip({ id: c.id, e: null, m: sel });
      }
    },
    [seekTo, selectShots, setSelection],
  );
  /** Show in full set: Cuts, at the clip, with its part of the set selected */
  const showInSet = useCallback(
    (c: Clip) => {
      jumpToClip(c);
      navigate(`/p/${projectId}/cuts`);
    },
    [jumpToClip, navigate, projectId],
  );

  return { clipBank, clipUi, clipFocus, setClipFocus, pendingFocus, setPendingFocus, showInSet };
}

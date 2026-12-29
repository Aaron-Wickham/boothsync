/** Sync check: the spot being looked at, how it is drawn, and whether it is being lined up by hand. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Camera, Fps, Project, Recording, SyncResult } from "../api/types";
import { toMaster, toRecording } from "./syncMap";
import { defaultCheckPoint, frameTicks, lacksAudioTrack, pointKey, residuals as residualsOf, windowAround, ZOOMS, type Zoom } from "./syncReview";
import { chooseWaveMode, chosenWaveMode, defaultWaveMode, type WaveMode } from "./waveMode";
import { findRoom } from "./roomSound";

/** The check: this many seconds of music around the spot, over and over, with the picture playing along. */
export const CHECK_S = 8;

/** The fit without the user's nudge: the master window stays put while a nudge moves the camera trace. */
const unnudged = (s: SyncResult): SyncResult => ({ ...s, nudge_s: 0 });

interface PointState {
  key: string;
  idx: number;
  masterT: number;
  visited: ReadonlySet<number>;
}

function initialPoint(sync: SyncResult | undefined, durationS: number): PointState {
  const key = pointKey(sync);
  if (sync && sync.windows.length) {
    const idx = defaultCheckPoint(sync.windows);
    return { key, idx, masterT: toMaster(unnudged(sync), sync.windows[idx].rec_t), visited: new Set([idx]) };
  }
  const masterT = Math.max(ZOOMS[0] / 2, sync && sync.status !== "manual_required" ? toMaster(sync, durationS / 2) : durationS / 2);
  return { key, idx: -1, masterT, visited: new Set() };
}

interface Inputs {
  project: Project;
  camera: Camera;
  rec: Recording;
  sync: SyncResult | undefined;
  fps: Fps;
  stored: SyncResult["status"] | undefined;
  hasResult: boolean;
  /** the engine couldn't match it: it has to be lined up by hand */
  needsOffset: boolean;
  /** "Looks off?" was pressed on a camera that is in time */
  fixing: boolean;
}

export type SyncView = ReturnType<typeof useSyncView>;

export function useSyncView({ project, camera, rec, sync, fps, stored, hasResult, needsOffset, fixing }: Inputs) {
  // ---- where we look: re-derived whenever a new fit lands (not on a nudge or an accept) ----
  const [pt, setPt] = useState<PointState>(() => initialPoint(sync, rec.duration_s));
  const pk = pointKey(sync);
  let point = pt;
  if (pt.key !== pk) {
    const fresh = initialPoint(sync, rec.duration_s);
    // A result without windows (an offset set by hand) keeps him on the moment he just aligned;
    // only a new fit with check points moves the view to its default point.
    point = sync && sync.windows.length ? fresh : { ...fresh, masterT: pt.masterT };
    setPt(point);
  }
  const { idx: pointIdx, masterT, visited } = point;
  const setMasterT = useCallback((t: number | ((cur: number) => number)) => setPt((p) => ({ ...p, masterT: typeof t === "function" ? t(p.masterT) : t })), []);
  const windows = useMemo(() => sync?.windows ?? [], [sync?.windows]);
  const res = useMemo(() => (sync ? residualsOf(sync) : []), [sync]);
  const selectPoint = useCallback(
    (i: number) => {
      if (!sync || !windows[i]) return;
      const t = toMaster(unnudged(sync), windows[i].rec_t);
      setPt((p) => ({ ...p, idx: i, masterT: t, visited: new Set([...p.visited, i]) }));
    },
    [sync, windows],
  );
  const [zoom, setZoom] = useState<Zoom>(ZOOMS[0]);
  const [pickedMode, setPickedMode] = useState<WaveMode | null>(chosenWaveMode);
  const mode: WaveMode = pickedMode ?? defaultWaveMode(zoom);
  const modeLabel = mode === "beats" ? "Beats" : "Waveform";
  const pickMode = useCallback((m: WaveMode) => {
    chooseWaveMode(m);
    setPickedMode(m);
  }, []);
  const mappedRecT = sync && stored !== "pending" && !needsOffset ? toRecording(sync, masterT) : masterT;

  // ---- line up by hand: the whole body for a camera with no audio, on M (or Fine-tune) for one with audio ----
  const [lineUp, setLineUp] = useState(false);
  const lineUpShown = needsOffset || lineUp;
  /** The guided fix: opens itself when the engine isn't sure, else only when asked for. */
  const fixShown = hasResult && !lineUpShown && (stored === "needs_review" || fixing);
  /** Everything for doing it by ear and by eye in detail: the waveform, the spots, the span, the numbers. */
  const [toolsWanted, setToolsOpen] = useState(false);
  const toolsOpen = toolsWanted && fixShown;
  const wavesShown = toolsOpen || lineUpShown;
  /** Room sound has no picture: its sound is drawn over the music's from the start, and the two play as one. */
  const isRoom = !!findRoom(project, camera.id);
  const checksByEar = isRoom && !wavesShown;
  /** what is drawn: the whole check for room sound, else the chosen span */
  const span = checksByEar ? CHECK_S : zoom;
  const win = windowAround(masterT, span);
  const ticks = useMemo(() => (span <= 0.25 && !isRoom ? frameTicks({ start: win.start, end: win.end }, fps) : []), [span, isRoom, win.start, win.end, fps]);
  /** No sound on this camera: leaving the flow is "Close", not "Back to listening". */
  const silentCamera = lacksAudioTrack(rec);
  const [typedOpen, setTypedOpen] = useState(false);
  /** The camera time stays on the recording. */
  const clampCam = (t: number) => Math.min(rec.duration_s, Math.max(0, t));
  const [camT, setCamT] = useState(() => clampCam(mappedRecT));
  const manualInput = useRef<HTMLInputElement>(null);
  const frameRecT = lineUpShown ? camT : mappedRecT;
  const [focusManual, setFocusManual] = useState(0);
  /** "Lined up." after a save here, until the next decision. */
  const [linedUp, setLinedUp] = useState(false);
  const openLineUp = useCallback(() => {
    if (!hasResult && !needsOffset) return;
    if (!lineUpShown) setCamT(clampCam(mappedRecT));
    setLineUp(true);
    // clampCam only reads rec.duration_s, fixed for this inspector (keyed by recording)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasResult, needsOffset, lineUpShown, mappedRecT]);
  /** M: the flow with its typed field open and focused. */
  const openManual = useCallback(() => {
    if (!hasResult && !needsOffset) return;
    openLineUp();
    setTypedOpen(true);
    setFocusManual((n) => n + 1);
  }, [hasResult, needsOffset, openLineUp]);
  useEffect(() => {
    if (focusManual) manualInput.current?.focus();
  }, [focusManual]);

  return {
    masterT, setMasterT, mappedRecT, pointIdx, visited, windows, res, selectPoint, zoom, setZoom, mode, modeLabel, pickMode, span, win, ticks,
    isRoom, checksByEar, silentCamera, fixShown, toolsOpen, setToolsOpen, wavesShown, lineUpShown, setLineUp, openLineUp, openManual,
    typedOpen, setTypedOpen, manualInput, camT, setCamT, frameRecT, linedUp, setLinedUp,
  };
}

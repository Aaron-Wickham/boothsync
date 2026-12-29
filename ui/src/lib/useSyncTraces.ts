/** Sync check: the music's and the camera's sound around the spot, fetched as the view moves. */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { Project, Recording, SyncResult } from "../api/types";
import { toMaster } from "./syncMap";
import { cameraRange } from "./syncReview";
import type { WaveMode } from "./waveMode";
import type { PeakSpan } from "../components/Waveform";
import { soundKey } from "./roomSound";
import type { SyncView } from "./useSyncView";

const FALLBACK_WIDTH = 800;
/** Debounce for refetching peaks and audition clips after a nudge, zoom or resize. */
export const REFETCH_MS = 150;

/** Full-band sample peak below this (-60 dBFS) is no audio; real GoPro gig audio on #012 never went below 0.015 in any 250 ms window. */
const SILENT_PEAK = 1e-3;

interface Inputs {
  project: Project;
  rec: Recording;
  sync: SyncResult | undefined;
  hasResult: boolean;
  masterAvailable: boolean;
  view: SyncView;
}

export function useSyncTraces({ project, rec, sync, hasResult, masterAvailable, view }: Inputs) {
  const { isRoom, mode, span, wavesShown, win } = view;
  // ---- waveform --------------------------------------------------------------
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  const onWidth = useCallback((px: number) => setWidth(px > 0 ? px : FALLBACK_WIDTH), []);
  const [masterPeaks, setMasterPeaks] = useState<PeakSpan | null>(null);
  const [camPeaks, setCamPeaks] = useState<{ peaks: number[]; recStart: number; recEnd: number; mode: WaveMode; peakAbs: number | null } | null>(null);
  const [loadingMaster, setLoadingMaster] = useState(false);
  const [loadingCam, setLoadingCam] = useState(false);
  const [masterError, setMasterError] = useState(false);
  const [camError, setCamError] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  /** Peaks (min/max pairs) or the onset envelope (one value per point) of the same window. */
  const fetchTrace = (source: string, start: number, end: number, points: number): Promise<{ data: number[]; peakAbs: number | null }> =>
    mode === "beats"
      ? api.getEnvelope(project.id, source, start, end, points).then((r) => ({ data: r.values, peakAbs: r.full_peak_abs }))
      : api.waveform(project.id, source, start, end, points).then((r) => ({ data: r.peaks, peakAbs: null }));
  const pts = (len: number) => Math.max(1, Math.min(4000, Math.round((width * len) / span)));

  const masterStart = Math.max(0, win.start);
  const masterEnd = Math.min(project.master_audio?.duration_s ?? win.end, win.end);
  useEffect(() => {
    if (!(wavesShown || isRoom) || !masterAvailable || masterEnd <= masterStart) {
      setMasterPeaks(null);
      return;
    }
    let live = true;
    setLoadingMaster(true);
    const t = setTimeout(() => {
      fetchTrace("master", masterStart, masterEnd, pts(masterEnd - masterStart)).then(
        (r) => {
          if (!live) return;
          setMasterPeaks({ peaks: r.data, masterStart, masterEnd, mode });
          setMasterError(false);
          setLoadingMaster(false);
        },
        () => {
          if (!live) return;
          setMasterError(true);
          setLoadingMaster(false);
        },
      );
    }, REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // pts() follows width and zoom, which are dependencies
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, wavesShown, isRoom, masterAvailable, masterStart, masterEnd, width, span, mode, retryToken]);

  const range = (wavesShown || isRoom) && sync && hasResult ? cameraRange(sync, win, rec.duration_s) : null;
  const rangeKey = range ? `${range.recStart.toFixed(5)}|${range.recEnd.toFixed(5)}` : "";
  useEffect(() => {
    if (!range) {
      setCamPeaks(null);
      return;
    }
    let live = true;
    const { recStart, recEnd } = range;
    setLoadingCam(true);
    const t = setTimeout(() => {
      fetchTrace(rec.id, recStart, recEnd, pts(recEnd - recStart)).then(
        (r) => {
          if (!live) return;
          setCamPeaks({ peaks: r.data, recStart, recEnd, mode, peakAbs: r.peakAbs });
          setCamError(false);
          setLoadingCam(false);
        },
        () => {
          if (!live) return;
          setCamError(true);
          setLoadingCam(false);
        },
      );
    }, REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // rangeKey stands for range: a nudge only refetches once the mapped range really moved
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, soundKey(rec), rangeKey, width, span, mode, retryToken]);

  const camSpan: PeakSpan | null =
    camPeaks && sync ? { peaks: camPeaks.peaks, masterStart: toMaster(sync, camPeaks.recStart), masterEnd: toMaster(sync, camPeaks.recEnd), mode: camPeaks.mode } : null;
  const camSilent =
    !!camPeaks && !loadingCam && (camPeaks.mode === "beats" && camPeaks.peakAbs !== null ? camPeaks.peakAbs < SILENT_PEAK : camPeaks.peaks.every((p) => Math.abs(p) < SILENT_PEAK));
  const noun = mode === "beats" ? "beats" : "waveform";
  const waveErrorText =
    masterError && camError
      ? `Couldn't load the ${noun}.`
      : masterError
        ? `Couldn't load the music's ${noun}.`
        : camError
          ? `Couldn't load the ${isRoom ? "room" : "camera"} ${noun}.`
          : null;

  return { onWidth, masterPeaks, camSpan, camSilent, loadingMaster, loadingCam, noun, waveErrorText, setMasterError, setCamError, setRetryToken };
}

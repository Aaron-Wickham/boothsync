import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { View } from "./timeline";
import type { Bands } from "./waveBands";

export interface MasterPeaks {
  /** min/max pairs */
  peaks: number[];
  /** Master time the peaks cover. */
  start: number;
  end: number;
  /** low / mid / high per bucket, when the engine sent them (else the lane draws one colour) */
  bands?: Bands;
}

/** Wait this long after the last zoom or pan before asking for new peaks. */
export const PEAKS_DEBOUNCE_MS = 150;
/** The engine's cap on `points`. */
const MAX_POINTS = 4000;

/**
 * Master peaks for the visible part of the master, one point per px, refetched 150 ms after the
 * view settles. The previous result stays until the new one lands (the lane stretches it).
 * Asks for frequency bands; when that request fails it asks again for plain peaks, so the lane
 * falls back to the single-colour waveform and only says "unavailable" when both fail. Each view
 * asks again (no session latch); a master without band data is drawn plain by `usableBands`.
 */
export function useMasterPeaks(projectId: string, enabled: boolean, view: View, masterDuration: number, widthPx: number) {
  const [span, setSpan] = useState<MasterPeaks | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const start = Math.max(0, view.start);
  const end = Math.min(masterDuration, view.end);
  const visibleSpan = view.end - view.start;
  const points = visibleSpan > 0 ? Math.min(MAX_POINTS, Math.max(1, Math.round((widthPx * (end - start)) / visibleSpan))) : 0;

  useEffect(() => {
    if (!enabled || end <= start || points < 1 || widthPx <= 0) return;
    let live = true;
    const timer = setTimeout(() => {
      const plain = () => (live ? api.waveform(projectId, "master", start, end, points) : Promise.reject(new Error("stale")));
      api
        .waveform(projectId, "master", start, end, points, { bands: true })
        .catch(plain)
        .then(
          (r) => {
            if (!live) return;
            setSpan(r.bands ? { peaks: r.peaks, start, end, bands: r.bands } : { peaks: r.peaks, start, end });
            setError(false);
          },
          () => {
            if (live) setError(true);
          },
        );
    }, PEAKS_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [projectId, enabled, start, end, points, widthPx, attempt]);

  const retry = useCallback(() => {
    setError(false);
    setAttempt((n) => n + 1);
  }, []);

  return { span, error, retry };
}

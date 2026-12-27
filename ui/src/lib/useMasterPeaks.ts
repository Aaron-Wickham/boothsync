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
export const PEAKS_DEBOUNCE_MS = 60;
/** The engine's cap on `points`. */
const MAX_POINTS = 4000;

/** The stretch to ask for: the view and up to its own length on each side, at the view's points per second. */
export function around(start: number, end: number, duration: number, points: number): { a: number; b: number; n: number } {
  const len = end - start;
  if (len <= 0 || points < 1) return { a: start, b: end, n: points };
  const pad = Math.min(len, (len * (MAX_POINTS / points - 1)) / 2);
  const a = Math.max(0, start - pad);
  const b = Math.min(Math.max(duration, end), end + pad);
  return { a, b, n: Math.min(MAX_POINTS, Math.max(1, Math.round((points * (b - a)) / len))) };
}

/**
 * Master peaks for the visible part of the master and as much again on each side, one point per px,
 * refetched soon after a zoom, or once a pan leaves what is held. The previous result stays until the new one lands (the lane stretches it).
 * Asks for frequency bands; when that request fails it asks again for plain peaks, so the lane
 * falls back to the single-colour waveform and only says "unavailable" when both fail. Each view
 * asks again (no session latch), and so does other music (`music`: its file, as it is now); a master without band data is drawn plain by `usableBands`.
 */
export function useMasterPeaks(projectId: string, enabled: boolean, view: View, masterDuration: number, widthPx: number, music = "") {
  const of = `${projectId} ${music}`;
  const [span, setSpan] = useState<(MasterPeaks & { of: string; density: number }) | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const start = Math.max(0, view.start);
  const end = Math.min(masterDuration, view.end);
  const visibleSpan = view.end - view.start;
  const points = visibleSpan > 0 ? Math.min(MAX_POINTS, Math.max(1, Math.round((widthPx * (end - start)) / visibleSpan))) : 0;

  const near = around(start, end, masterDuration, points);
  // a pan inside what is held needs nothing new; a zoom does (its points are another size)
  const held = !error && span !== null && span.of === of && span.start <= start + 1e-6 && span.end >= end - 1e-6 && Math.abs(span.density * (end - start) - points) <= 1;

  useEffect(() => {
    if (held || !enabled || end <= start || points < 1 || widthPx <= 0) return;
    let live = true;
    const { a, b, n } = near;
    const timer = setTimeout(() => {
      const plain = () => (live ? api.waveform(projectId, "master", a, b, n) : Promise.reject(new Error("stale")));
      api
        .waveform(projectId, "master", a, b, n, { bands: true })
        .catch(plain)
        .then(
          (r) => {
            if (!live) return;
            const got = { peaks: r.peaks, start: a, end: b, of, density: n / (b - a) };
            setSpan(r.bands ? { ...got, bands: r.bands } : got);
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
    // `near` follows from start, end and points
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, of, enabled, start, end, points, widthPx, attempt, held]);

  const retry = useCallback(() => {
    setError(false);
    setAttempt((n) => n + 1);
  }, []);

  return { span, error, retry };
}

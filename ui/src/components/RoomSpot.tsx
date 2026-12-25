/** Lining a room sound up by hand: its own sound around the chosen moment, where a camera shows its frame. */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import type { WaveMode } from "../lib/waveMode";
import Waveform, { type PeakSpan } from "./Waveform";

const REFETCH_MS = 150;

export default function RoomSpot({ projectId, recId, label, t, span, durationS, mode }: { projectId: string; recId: string; label: string; t: number; span: number; durationS: number; mode: WaveMode }) {
  const [width, setWidth] = useState(400);
  const onWidth = useCallback((px: number) => px > 0 && setWidth(px), []);
  const [got, setGot] = useState<PeakSpan | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const win = { start: t - span / 2, end: t + span / 2 };
  const a = Math.max(0, win.start);
  const b = Math.min(durationS, win.end);
  useEffect(() => {
    if (b <= a) return;
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      const points = Math.max(1, Math.round((width * (b - a)) / span));
      const read = mode === "beats" ? api.getEnvelope(projectId, recId, a, b, points).then((r) => r.values) : api.waveform(projectId, recId, a, b, points).then((r) => r.peaks);
      read
        .then(
          (peaks) => {
            if (!live) return;
            setGot({ peaks, masterStart: a, masterEnd: b, mode });
            setFailed(false);
          },
          () => live && setFailed(true),
        )
        .finally(() => live && setLoading(false));
    }, REFETCH_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [projectId, recId, a, b, span, width, mode]);
  return (
    <>
      <Waveform window={win} master={got} camera={null} ticks={[]} loading={loading} label={label} playhead={null} onWidth={onWidth} />
      {failed && <p className="muted">Couldn't load the room sound.</p>}
    </>
  );
}

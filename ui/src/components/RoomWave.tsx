/** A room sound's picture: the shape of its sound, where a camera shows a frame of its footage. */
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { Recording } from "../api/types";
import { soundKey } from "../lib/roomSound";
import { Icon } from "../ui/Icon";

const BARS = 48;
/** the quietest bar still shows, so a silent stretch reads as a line */
const MIN_BAR = 0.04;

/** Bar heights 0..1 from min/max peaks, the loudest filling the picture. */
export function barHeights(peaks: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < peaks.length; i += 2) out.push(Math.max(Math.abs(peaks[i]), Math.abs(peaks[i + 1])));
  const top = Math.max(0, ...out);
  return out.map((v) => Math.max(MIN_BAR, top > 0 ? v / top : 0));
}

export default function RoomWave({ projectId, recordings }: { projectId: string; recordings: Recording[] }) {
  // the longest one that is ready to read
  const rec = recordings.filter((r) => r.proxy_path).reduce<Recording | null>((a, r) => (a && a.duration_s >= r.duration_s ? a : r), null);
  const key = rec ? soundKey(rec) : null;
  const [got, setGot] = useState<{ key: string; bars: number[] } | null>(null);
  const recId = rec?.id;
  const length = rec?.duration_s ?? 0;
  useEffect(() => {
    if (!key || !recId) return;
    let live = true;
    Promise.resolve(api.waveform(projectId, recId, 0, length, BARS)).then(
      (w) => live && setGot({ key, bars: barHeights(w?.peaks ?? []) }),
      () => {}, // no shape: the picture keeps its icon
    );
    return () => {
      live = false;
    };
  }, [projectId, recId, key, length]);
  const bars = got && got.key === key ? got.bars : [];
  return (
    <span className="cam-pic room-wave" aria-hidden="true">
      {bars.length ? (
        <svg viewBox={`0 0 ${bars.length * 2} 100`} preserveAspectRatio="none">
          {bars.map((h, i) => (
            <rect key={i} x={i * 2 + 0.5} width={1} y={50 - h * 38} height={h * 76} />
          ))}
        </svg>
      ) : (
        <Icon name="roomSound" size={20} />
      )}
    </span>
  );
}

import { useEffect, useRef } from "react";
import { peakScale, prepare, token } from "../lib/canvas";
import type { TimeWindow } from "../lib/syncReview";
import { useCanvasSize } from "./CheckPointStrip";

export interface PeakSpan {
  /** min/max pairs */
  peaks: number[];
  /** Master-time span the peaks cover (for the camera: under the CURRENT, optimistic mapping). */
  masterStart: number;
  masterEnd: number;
}

interface Props {
  window: TimeWindow;
  master: PeakSpan | null;
  camera: PeakSpan | null;
  /** Frame boundaries (master time) drawn as faint gridlines; empty for none. */
  ticks: number[];
  /** Previous trace stays on screen at 45% while new peaks load. */
  loading: boolean;
  label: string;
  /** 0..1 across the window while auditioning, else null. */
  playhead: number | null;
  onWidth?: (px: number) => void;
}

/** Master filled in --wave-master, camera as a 1.5px envelope in --wave-cam, centre hairline, optional frame ticks. */
export default function Waveform({ window: win, master, camera, ticks, loading, label, playhead, onWidth }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(box);

  useEffect(() => {
    if (box.current && onWidth) onWidth(box.current.clientWidth);
  }, [size, onWidth]);

  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const p = prepare(c, el.clientWidth, el.clientHeight);
    if (!p) return;
    const { ctx, w, h } = p;
    const mid = h / 2;
    const span = win.end - win.start;
    const x = (t: number) => ((t - win.start) / span) * w;

    if (ticks.length) {
      ctx.fillStyle = token(el, "--border");
      for (const t of ticks) ctx.fillRect(Math.round(x(t)), 0, 1, h);
    }

    if (master && master.peaks.length >= 2) {
      const pk = master.peaks;
      const n = pk.length / 2;
      const k = peakScale(pk);
      const x0 = x(master.masterStart);
      const bw = (x(master.masterEnd) - x0) / n;
      ctx.fillStyle = token(el, "--wave-master");
      for (let i = 0; i < n; i++) {
        const top = mid - (pk[2 * i + 1] / k) * (mid - 2);
        const bot = mid - (pk[2 * i] / k) * (mid - 2);
        ctx.fillRect(x0 + i * bw, top, Math.max(1, bw), Math.max(1, bot - top));
      }
    }

    if (camera && camera.peaks.length >= 2) {
      const n = camera.peaks.length / 2;
      const k = peakScale(camera.peaks);
      const x0 = x(camera.masterStart);
      const x1 = x(camera.masterEnd);
      ctx.strokeStyle = token(el, "--wave-cam");
      ctx.lineWidth = 1.5;
      for (const off of [1, 0]) {
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const px = x0 + ((i + 0.5) / n) * (x1 - x0);
          const py = mid - (camera.peaks[2 * i + off] / k) * (mid - 2);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }

    ctx.fillStyle = token(el, "--border-strong");
    ctx.fillRect(Math.round(w / 2), 0, 1, h);
  }, [win.start, win.end, master, camera, ticks, size]);

  return (
    <div ref={box} className={`waveform${loading ? " dim" : ""}`}>
      <canvas ref={canvas} role="img" aria-label={label} />
      {playhead !== null && <span className="playhead" style={{ left: `${Math.min(1, Math.max(0, playhead)) * 100}%` }} aria-hidden="true" />}
    </div>
  );
}

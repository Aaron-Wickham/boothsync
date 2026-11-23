import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import { peakScale, prepare, token } from "../lib/canvas";
import { traceX } from "../lib/trace";
import type { WaveMode } from "../lib/waveMode";
import type { TimeWindow } from "../lib/syncReview";
import { useCanvasSize } from "./CheckPointStrip";
import { useWindowDrag } from "./useWindowDrag";

export interface PeakSpan {
  /** min/max pairs */
  peaks: number[];
  /** Master-time span the peaks cover (for the camera: under the CURRENT, optimistic mapping). */
  masterStart: number;
  masterEnd: number;
  /** What the numbers are: peaks (min/max pairs) or beat-envelope values (0..1, left-edge points). */
  mode: WaveMode;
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
  /**
   * The playhead's own element, for a caller that moves it every frame: it writes `style.left` and `hidden`
   * straight to it (no render per frame). When given, `playhead` is not used.
   */
  playheadRef?: Ref<HTMLSpanElement>;
  onWidth?: (px: number) => void;
  /** Drag the camera's line sideways to move it (seconds, later = positive), sent once on release. */
  onDrag?: (deltaS: number) => void;
  /** a tooltip over the trace (what the two lines are, how to move one) */
  title?: string;
}

/** Master filled in --wave-master, camera as a 1.5px envelope in --wave-cam, centre hairline, optional frame ticks. */
export default function Waveform({ window: win, master, camera: camIn, ticks, loading, label, playhead, playheadRef, onWidth, onDrag, title }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(box);
  // while dragging: how far the camera's line has moved (seconds); it is drawn there and sent on release
  const [dragS, setDragS] = useState<number | null>(null);
  const camera = useMemo(() => (camIn && dragS ? { ...camIn, masterStart: camIn.masterStart + dragS, masterEnd: camIn.masterEnd + dragS } : camIn), [camIn, dragS]);
  const drag = useWindowDrag();
  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!onDrag || e.button !== 0 || !box.current) return;
    const el = box.current;
    const x0 = e.clientX;
    const perPx = (win.end - win.start) / Math.max(1, el.clientWidth);
    el.setPointerCapture?.(e.pointerId);
    let d = 0;
    drag({
      move: (ev) => {
        d = Math.round((ev.clientX - x0) * perPx * 1000) / 1000;
        setDragS(d);
      },
      // only a release moves the camera: a cancelled drag (or the inspector going away) puts the line back
      up: () => {
        if (Math.abs(d) >= 0.001) onDrag(d);
      },
      end: () => setDragS(null),
    });
  };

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

    // Each trace is drawn by the mode it was fetched in, so a view switch keeps the old trace
    // (dimmed by `loading`) until the new one lands, and the two traces may differ for a moment.
    const base = h - 2;
    const amp = h - 4;
    if (master && master.mode === "beats" && master.peaks.length >= 1) {
      // onset envelope, 0..1: a filled area; point k covers its left edge
      const n = master.peaks.length;
      ctx.fillStyle = token(el, "--wave-master");
      for (let i = 0; i < n; i++) {
        const v = Math.min(1, Math.max(0, master.peaks[i]));
        if (v > 0) {
          const xl = traceX(master, i, n, x);
          ctx.fillRect(xl, base - v * amp, Math.max(1, traceX(master, i + 1, n, x) - xl), v * amp);
        }
      }
    } else if (master && master.mode === "waveform" && master.peaks.length >= 2) {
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

    if (camera && camera.mode === "beats" && camera.peaks.length >= 1) {
      // a step line (each value holds across its point), so it sits exactly on the master's bars
      const n = camera.peaks.length;
      ctx.strokeStyle = token(el, "--wave-cam");
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const py = base - Math.min(1, Math.max(0, camera.peaks[i])) * amp;
        const xl = traceX(camera, i, n, x);
        if (i === 0) ctx.moveTo(xl, py);
        else ctx.lineTo(xl, py);
        ctx.lineTo(traceX(camera, i + 1, n, x), py);
      }
      ctx.stroke();
    } else if (camera && camera.mode === "waveform" && camera.peaks.length >= 2) {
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
    <div ref={box} className={`waveform${loading ? " dim" : ""}${onDrag ? " draggable" : ""}${dragS !== null ? " dragging" : ""}`} title={title} onPointerDown={startDrag}>
      <canvas ref={canvas} role="img" aria-label={label} />
      {dragS !== null && (
        <span className="drag-amount mono" aria-hidden="true">
          {`${dragS >= 0 ? "+" : "−"}${Math.round(Math.abs(dragS) * 1000)} ms ${dragS >= 0 ? "later" : "earlier"}`}
        </span>
      )}
      {playheadRef ? <span ref={playheadRef} className="playhead" hidden aria-hidden="true" /> : playhead !== null && <span className="playhead" style={{ left: `${Math.min(1, Math.max(0, playhead)) * 100}%` }} aria-hidden="true" />}
    </div>
  );
}

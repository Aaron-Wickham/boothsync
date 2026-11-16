import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent } from "react";
import type { SyncWindow } from "../api/types";
import { prepare, token } from "../lib/canvas";
import { formatDuration } from "../lib/timecode";

const MINUS = "−";

/** Vertical position 0..1 (top..bottom) for a residual, clamped to ±1 frame with ±½ frame gridlines at 0.25/0.75. */
export const residualY = (residual: number, frameS: number): number => 0.5 - Math.max(-1, Math.min(1, residual / frameS)) / 2;

export function pointName(w: SyncWindow, residual: number): string {
  const ms = residual * 1000;
  const r = Math.abs(ms) < 0.05 ? "0.0" : `${ms < 0 ? MINUS : "+"}${Math.abs(ms).toFixed(1)}`;
  return `Window at ${formatDuration(w.rec_t)}, residual ${r} ms${w.inlier ? "" : ", outlier"}`;
}

const DOT = 6;

const xFraction = (t: number, durationS: number) => (durationS > 0 ? Math.min(1, Math.max(0, t / durationS)) : 0);

interface Props {
  windows: SyncWindow[];
  residuals: number[];
  frameS: number;
  durationS: number;
  selected: number;
  onSelect: (i: number) => void;
}

/** Every SyncWindow along the recording: residual against the fitted line. Canvas for the marks, a listbox for input. */
export default function CheckPointStrip({ windows, residuals, frameS, durationS, selected, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useId();
  const xOf = (t: number) => xFraction(t, durationS);

  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const p = prepare(c, el.clientWidth, el.clientHeight);
    if (!p) return;
    const { ctx, w, h } = p;
    ctx.fillStyle = token(el, "--border");
    ctx.fillRect(0, Math.round(h * 0.25), w, 1);
    ctx.fillRect(0, Math.round(h * 0.75), w, 1);
    ctx.fillStyle = token(el, "--border-strong");
    ctx.fillRect(0, Math.round(h * 0.5), w, 1);
    const muted = token(el, "--text-muted");
    const xOf = (t: number) => xFraction(t, durationS);
    windows.forEach((win, i) => {
      const px = xOf(win.rec_t) * w;
      const py = residualY(residuals[i], frameS) * h;
      ctx.beginPath();
      ctx.arc(px, py, DOT / 2, 0, Math.PI * 2);
      if (win.inlier) {
        ctx.fillStyle = muted;
        ctx.fill();
      } else {
        ctx.strokeStyle = muted;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    });
    const s = windows[selected];
    if (s) {
      ctx.beginPath();
      ctx.arc(xOf(s.rec_t) * w, residualY(residuals[selected], frameS) * h, DOT, 0, Math.PI * 2);
      ctx.strokeStyle = token(el, "--accent");
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [windows, residuals, frameS, durationS, selected]);

  const onKey = (e: KeyboardEvent) => {
    const last = windows.length - 1;
    const to = e.key === "ArrowRight" ? selected + 1 : e.key === "ArrowLeft" ? selected - 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    onSelect(Math.max(0, Math.min(last, to)));
  };

  return (
    <div className="strip">
      <div className="strip-y mono" aria-hidden="true">
        <span>+½f</span>
        <span>0</span>
        <span>{MINUS}½f</span>
      </div>
      <div
        ref={box}
        className="strip-plot"
        role="listbox"
        aria-label="Check points"
        tabIndex={0}
        aria-activedescendant={selected >= 0 ? `${base}-${selected}` : undefined}
        onKeyDown={onKey}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {windows.map((w, i) => (
          <div
            key={i}
            id={`${base}-${i}`}
            role="option"
            aria-selected={i === selected}
            aria-label={pointName(w, residuals[i])}
            className="strip-hit"
            style={{ left: `${xOf(w.rec_t) * 100}%`, top: `${residualY(residuals[i], frameS) * 100}%` }}
            onClick={() => onSelect(i)}
          />
        ))}
      </div>
      <div className="strip-x mono" aria-hidden="true">
        <span>0:00</span>
        <span>{formatDuration(durationS / 2)}</span>
        <span>{formatDuration(durationS)}</span>
      </div>
    </div>
  );
}

interface BarProps {
  value: number;
  durationS: number;
  label: string;
  onPick: (recT: number) => void;
}

/** Stand-in for the strip when there are no windows (set by hand): click anywhere along the recording. */
export function TimeBar({ value, durationS, label, onPick }: BarProps) {
  const pick = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width > 0) onPick(((e.clientX - r.left) / r.width) * durationS);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "PageUp" ? 30 : e.key === "PageDown" ? -30 : 0;
    if (!step || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    onPick(Math.max(0, Math.min(durationS, value + step)));
  };
  return (
    <div className="strip">
      <div
        className="timebar"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(durationS)}
        aria-valuenow={Math.round(value)}
        aria-valuetext={formatDuration(value)}
        onClick={pick}
        onKeyDown={onKey}
      >
        <span className="timebar-mark" style={{ left: `${durationS > 0 ? (value / durationS) * 100 : 0}%` }} />
      </div>
      <div className="strip-x mono" aria-hidden="true">
        <span>0:00</span>
        <span>{formatDuration(durationS / 2)}</span>
        <span>{formatDuration(durationS)}</span>
      </div>
    </div>
  );
}

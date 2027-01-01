import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from "react";
import type { SyncWindow } from "../api/types";
import { prepare, token } from "../lib/canvas";
import { residualMark } from "../lib/syncReview";
import { formatDuration } from "../lib/timecode";
import { tickLabel } from "../lib/timeline";
import { useWindowDrag } from "./useWindowDrag";

/** "Spot at 2:10, 4.0 ms above the line, listened": the legend's words (on the line = agrees, faded = listened). */
export function pointName(w: SyncWindow, residual: number, visited = false): string {
  const ms = residual * 1000;
  const where = Math.abs(ms) < 0.05 ? "on the line" : `${Math.abs(ms).toFixed(1)} ms ${ms > 0 ? "above" : "below"} the line`;
  return `Spot at ${formatDuration(w.rec_t)}, ${where}${w.inlier ? "" : ", doesn't agree"}${visited ? ", listened" : ""}`;
}

const DOT = 6;
const VISITED_ALPHA = 0.45;

const xFraction = (t: number, durationS: number) => (durationS > 0 ? Math.min(1, Math.max(0, t / durationS)) : 0);

/** Redraw trigger for a canvas: its box resizing or the display's pixel ratio changing. */
export function useCanvasSize(el: RefObject<HTMLElement | null>): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const node = el.current;
    const bump = () => setTick((n) => n + 1);
    const ro = typeof ResizeObserver !== "undefined" && node ? new ResizeObserver(bump) : null;
    if (ro && node) ro.observe(node);
    let mq: MediaQueryList | null = null;
    const watchDpr = () => {
      mq?.removeEventListener("change", onDpr);
      if (typeof window.matchMedia !== "function") return;
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      mq.addEventListener("change", onDpr);
    };
    const onDpr = () => {
      bump();
      watchDpr();
    };
    watchDpr();
    return () => {
      ro?.disconnect();
      mq?.removeEventListener("change", onDpr);
    };
  }, [el]);
  return tick;
}

interface Props {
  windows: SyncWindow[];
  residuals: number[];
  frameS: number;
  durationS: number;
  selected: number;
  /** Points he has already looked at: drawn dimmed so unchecked stretches stand out. */
  visited: ReadonlySet<number>;
  onSelect: (i: number) => void;
}

/** Every SyncWindow along the recording: residual against the fitted line. Canvas for the marks, a listbox for input. */
export default function CheckPointStrip({ windows, residuals, frameS, durationS, selected, visited, onSelect }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = useId();
  const size = useCanvasSize(box);

  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const p = prepare(c, el.clientWidth, el.clientHeight);
    if (!p) return;
    const { ctx, w, h } = p;
    const xOf = (t: number) => xFraction(t, durationS) * w;
    ctx.fillStyle = token(el, "--border");
    ctx.fillRect(0, Math.round(h * 0.25), w, 1);
    ctx.fillRect(0, Math.round(h * 0.75), w, 1);
    ctx.fillStyle = token(el, "--border-strong");
    ctx.fillRect(0, Math.round(h * 0.5), w, 1);
    const muted = token(el, "--text-muted");
    windows.forEach((win, i) => {
      const { y, clamped } = residualMark(residuals[i], frameS);
      const px = xOf(win.rec_t);
      const py = Math.min(h - DOT / 2, Math.max(DOT / 2, y * h));
      ctx.globalAlpha = visited.has(i) && i !== selected ? VISITED_ALPHA : 1;
      ctx.fillStyle = muted;
      ctx.strokeStyle = muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (clamped) {
        // beyond ±1 frame: a triangle pointing off the strip
        const tip = clamped > 0 ? 0 : h;
        const back = clamped > 0 ? DOT : h - DOT;
        ctx.moveTo(px, tip);
        ctx.lineTo(px - DOT / 2, back);
        ctx.lineTo(px + DOT / 2, back);
        ctx.closePath();
      } else {
        ctx.arc(px, py, DOT / 2, 0, Math.PI * 2);
      }
      if (win.inlier) ctx.fill();
      else ctx.stroke();
    });
    ctx.globalAlpha = 1;
    const s = windows[selected];
    if (s) {
      const { y } = residualMark(residuals[selected], frameS);
      ctx.beginPath();
      ctx.arc(xOf(s.rec_t), Math.min(h - DOT / 2, Math.max(DOT / 2, y * h)), DOT, 0, Math.PI * 2);
      ctx.strokeStyle = token(el, "--accent");
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [windows, residuals, frameS, durationS, selected, visited, size]);

  const onKey = (e: KeyboardEvent) => {
    const last = windows.length - 1;
    const to = e.key === "ArrowRight" ? selected + 1 : e.key === "ArrowLeft" ? selected - 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    onSelect(Math.max(0, Math.min(last, to)));
  };

  // Points sit ~8px apart on a long set: a click picks the nearest point by x, not whatever hit box is on top.
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0 || !windows.length) return;
    const fx = (e.clientX - r.left) / r.width;
    let best = 0;
    windows.forEach((w, i) => {
      if (Math.abs(xFraction(w.rec_t, durationS) - fx) < Math.abs(xFraction(windows[best].rec_t, durationS) - fx)) best = i;
    });
    onSelect(best);
  };

  return (
    <div className="strip">
      <div className="strip-y" aria-hidden="true">
        <span>Late</span>
        <span>In time</span>
        <span>Early</span>
      </div>
      <div
        ref={box}
        className="strip-plot"
        role="listbox"
        aria-label="Check points"
        tabIndex={0}
        aria-activedescendant={selected >= 0 ? `${base}-${selected}` : undefined}
        onKeyDown={onKey}
        onClick={onClick}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {windows.map((w, i) => {
          const { y } = residualMark(residuals[i], frameS);
          return (
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus -- the list keeps the focus and takes the keys (aria-activedescendant)
            <div
              key={i}
              id={`${base}-${i}`}
              role="option"
              aria-selected={i === selected}
              aria-label={pointName(w, residuals[i], visited.has(i))}
              className="strip-hit"
              style={{ left: `${xFraction(w.rec_t, durationS) * 100}%`, top: `${y * 100}%` }}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(i);
              }}
            />
          );
        })}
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
  /** PageUp/PageDown step, seconds. */
  bigStep: number;
  /** ← → step, seconds (default 1; one frame for a scrub). */
  step?: number;
  /** What its left end reads, when that isn't 0:00. */
  from?: number;
  /** Spoken value; defaults to the whole-second duration. */
  valueText?: string;
  /** Read-only while locked: no clicks or keys move it. */
  disabled?: boolean;
  onPick: (recT: number) => void;
}

/** Stand-in for the strip when there are no windows (set by hand): click or drag anywhere along the recording. */
export function TimeBar({ value, durationS, label, bigStep, from = 0, step: small = 1, valueText, disabled = false, onPick }: BarProps) {
  const startDrag = useWindowDrag();
  /** Picks the point under the pointer, and follows it until it is let go. Esc goes back to where it was. */
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width <= 0) return;
    const pick = (clientX: number) => onPick(xFraction(clientX - r.left, r.width) * durationS);
    pick(e.clientX);
    startDrag({ move: (m) => pick(m.clientX), cancel: () => onPick(value) });
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? small : e.key === "ArrowLeft" ? -small : e.key === "PageUp" ? bigStep : e.key === "PageDown" ? -bigStep : e.key === "Home" ? -durationS : e.key === "End" ? durationS : 0;
    if (disabled || !step || e.altKey || e.metaKey || e.ctrlKey) return;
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
        aria-valuetext={valueText ?? formatDuration(value)}
        aria-disabled={disabled || undefined}
        onPointerDown={onDown}
        onKeyDown={onKey}
      >
        <span className="timebar-mark" style={{ left: `${durationS > 0 ? (value / durationS) * 100 : 0}%` }} />
      </div>
      <div className="strip-x mono" aria-hidden="true">
        <span>{tickLabel(from)}</span>
        <span>{tickLabel(from + durationS / 2)}</span>
        <span>{tickLabel(from + durationS)}</span>
      </div>
    </div>
  );
}

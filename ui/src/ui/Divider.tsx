/**
 * A drag handle between two areas (`role="separator"`): drag it, or focus it and use the arrow keys (16 px a
 * step); a double-click puts that one size back. `sign` says which way the size grows: a side panel on the right
 * gets wider as its divider moves left (sign −1).
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export const DIVIDER_STEP = 16;

interface Props {
  /** "vertical": a line between columns (drag sideways); "horizontal": between rows (drag up and down) */
  orientation: "vertical" | "horizontal";
  label: string;
  value: number;
  min: number;
  max: number;
  /** +1: moving right / down grows the size; −1: moving left / up grows it */
  sign?: 1 | -1;
  onChange: (v: number) => void;
  /** double-click: back to the default */
  onReset?: () => void;
  className?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function Divider({ orientation, label, value, min, max, sign = 1, onChange, onReset, className }: Props) {
  const drag = useRef<{ start: number; from: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const vertical = orientation === "vertical";
  // unmounted mid-drag (a step change, a folded panel): the page's resize cursor goes with it
  useEffect(() => () => {
    if (drag.current) document.body.classList.remove("ws-dragging-x", "ws-dragging-y");
  }, []);
  const set = (v: number) => onChange(Math.round(clamp(v, min, max)));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const less = vertical ? "ArrowLeft" : "ArrowUp";
    const more = vertical ? "ArrowRight" : "ArrowDown";
    if (e.key !== less && e.key !== more) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's ← → seek and ↑ ↓ edge keys stay out of it
    set(value + (e.key === more ? 1 : -1) * sign * DIVIDER_STEP);
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { start: vertical ? e.clientX : e.clientY, from: value };
    setDragging(true);
    document.body.classList.add(vertical ? "ws-dragging-x" : "ws-dragging-y");
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    set(d.from + ((vertical ? e.clientX : e.clientY) - d.start) * sign);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    document.body.classList.remove("ws-dragging-x", "ws-dragging-y");
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      title={`${label} (drag, or ${vertical ? "← →" : "↑ ↓"}; double-click to reset)`}
      className={`ws-divider ${vertical ? "ws-divider-v" : "ws-divider-h"}${className ? ` ${className}` : ""}`}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      data-dragging={dragging || undefined}
      onDoubleClick={onReset}
    >
      <span className="ws-grip" aria-hidden="true" />
      {dragging && (
        <span className="ws-size mono" aria-hidden="true">
          {Math.round(value)} px
        </span>
      )}
    </div>
  );
}

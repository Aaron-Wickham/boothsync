/**
 * A drag handle between two areas (`role="separator"`): drag it, or focus it and use the arrow keys (16 px a
 * step); a double-click puts that one size back. `sign` says which way the size grows: a side panel on the right
 * gets wider as its divider moves left (sign −1).
 *
 * With `onDrag`, a drag is live without a render: every move goes to `onDrag` (which writes the size straight to
 * the page) and `onChange` gets the final size once, on release. `measure` reads the real size and its limit when
 * the drag starts, so the handle follows the pointer from the first pixel even when `value` is only a default.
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
  /** every move of a drag, before `onChange` gets the final size on release */
  onDrag?: (v: number) => void;
  /** the real size and its limit, read when a drag or a key press starts (they win over `value` and `max`) */
  measure?: () => { value: number; max: number } | null;
  /** double-click: back to the default */
  onReset?: () => void;
  className?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function Divider({ orientation, label, value, min, max, sign = 1, onChange, onDrag, measure, onReset, className }: Props) {
  const drag = useRef<{ start: number; from: number; max: number; last: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  // the size shown beside the handle during a live drag (the page already has it; `value` catches up on release)
  const [live, setLive] = useState<number | null>(null);
  const vertical = orientation === "vertical";
  // unmounted mid-drag (a step change, a folded panel): the page's resize cursor goes with it
  useEffect(() => () => {
    if (drag.current) document.body.classList.remove("ws-dragging-x", "ws-dragging-y");
  }, []);
  const now = () => measure?.() ?? { value, max };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const less = vertical ? "ArrowLeft" : "ArrowUp";
    const more = vertical ? "ArrowRight" : "ArrowDown";
    if (e.key !== less && e.key !== more) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's ← → seek and ↑ ↓ edge keys stay out of it
    const m = now();
    onChange(Math.round(clamp(m.value + (e.key === more ? 1 : -1) * sign * DIVIDER_STEP, min, Math.max(min, m.max))));
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const m = now();
    drag.current = { start: vertical ? e.clientX : e.clientY, from: m.value, max: Math.max(min, m.max), last: m.value };
    setDragging(true);
    document.body.classList.add(vertical ? "ws-dragging-x" : "ws-dragging-y");
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const v = Math.round(clamp(d.from + ((vertical ? e.clientX : e.clientY) - d.start) * sign, min, d.max));
    if (v === d.last) return;
    d.last = v;
    if (onDrag) {
      onDrag(v);
      setLive(v);
    } else onChange(v);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    setLive(null);
    if (onDrag && d.last !== d.from) onChange(d.last);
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
          {Math.round(live ?? value)} px
        </span>
      )}
    </div>
  );
}

/**
 * A drag handle between two areas (`role="separator"`): drag it, or focus it and use the arrow keys (16 px a
 * step); a double-click puts that one size back. `sign` says which way the size grows: a side panel on the right
 * gets wider as its divider moves left (sign −1).
 *
 * With `onDrag`, a drag is live without a render: every move goes to `onDrag` (which writes the size straight to
 * the page) and `onChange` gets the final size once, on release. `measure` reads the real size and its limit when
 * the drag starts (Esc puts it back), so the handle follows the pointer from the first pixel even when `value` is only a default.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useWindowDrag } from "../components/useWindowDrag";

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
  /** a live drag was cancelled: `onDrag` has put the size back, and this puts back anything else it changed */
  onCancel?: () => void;
  /** the real size and its limit, read when a drag or a key press starts (they win over `value` and `max`) */
  measure?: () => { value: number; max: number } | null;
  /** double-click: back to the default */
  onReset?: () => void;
  className?: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

export function Divider({ orientation, label, value, min, max, sign = 1, onChange, onDrag, onCancel, measure, onReset, className }: Props) {
  const start = useWindowDrag();
  const props = useRef({ onChange, onDrag, onCancel });
  props.current = { onChange, onDrag, onCancel };
  const [dragging, setDragging] = useState(false);
  // the size shown beside the handle during a live drag (the page already has it; `value` catches up on release)
  const [live, setLive] = useState<number | null>(null);
  const vertical = orientation === "vertical";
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
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const m = now();
    const at = (ev: { clientX: number; clientY: number }) => (vertical ? ev.clientX : ev.clientY);
    const x0 = at(e);
    const most = Math.max(min, m.max);
    let last = m.value;
    setDragging(true);
    document.body.classList.add(vertical ? "ws-dragging-x" : "ws-dragging-y");
    start({
      pointerId: e.pointerId,
      move: (ev) => {
        const v = Math.round(clamp(m.value + (at(ev) - x0) * sign, min, most));
        if (v === last) return;
        last = v;
        const p = props.current;
        if (p.onDrag) {
          p.onDrag(v);
          setLive(v);
        } else p.onChange(v);
      },
      up: () => {
        if (props.current.onDrag && last !== m.value) props.current.onChange(last);
      },
      cancel: () => {
        if (last === m.value) return;
        const p = props.current;
        (p.onDrag ?? p.onChange)(m.value);
        p.onCancel?.();
      },
      // the page's resize cursor goes with it, unmounted mid-drag (a step change, a folded panel) too
      end: () => {
        setDragging(false);
        setLive(null);
        document.body.classList.remove("ws-dragging-x", "ws-dragging-y");
      },
    });
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a separator with the focus is a control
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

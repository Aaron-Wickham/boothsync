/**
 * A lane's bottom edge in the lane names' column: drag it to make that lane taller or shorter, or focus it and use
 * ↑ ↓; a double-click puts the lane back to the shared size.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampFactor } from "../lib/laneSizes";

const KEY_STEP = 0.1;

export function LaneGrip({ name, factor, onChange }: { name: string; factor: number; onChange: (f: number | null) => void }) {
  const drag = useRef<{ y: number; h: number; f: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const h = e.currentTarget.parentElement?.getBoundingClientRect().height ?? 0;
    if (h <= 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { y: e.clientY, h, f: factor };
    setDragging(true);
    document.body.classList.add("ws-dragging-y");
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    onChange(clampFactor((d.f * Math.max(8, d.h + e.clientY - d.y)) / d.h));
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    document.body.classList.remove("ws-dragging-y");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation();
    onChange(clampFactor(factor + (e.key === "ArrowDown" ? KEY_STEP : -KEY_STEP)));
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={`${name} lane height`}
      aria-orientation="horizontal"
      aria-valuenow={Math.round(factor * 100)}
      aria-valuetext={`${Math.round(factor * 100)}%`}
      title={`${name} height (drag, or ↑ ↓; double-click to reset)`}
      className="lane-grip"
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(null)}
    >
      <span className="lane-grip-pill" aria-hidden="true" />
    </div>
  );
}

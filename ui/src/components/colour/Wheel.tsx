/** A colour wheel: the dot is how far, and towards which colour, a part of the picture is pushed. Its level is under it. */
import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { GradeWheel } from "../../api/types";
import { Slider } from "../../ui/Slider";
import { useDrag } from "./useDrag";

const HUES = ["red", "orange", "yellow", "green", "teal", "cyan", "blue", "purple", "pink"];
const AT = [0, 30, 60, 120, 160, 180, 240, 280, 320];
const STEP = 0.02;

/** "Towards blue, 24%", for a screen reader. */
export function wheelWords(x: number, y: number): string {
  const far = Math.round(Math.hypot(x, y) * 100);
  if (!far) return "No colour";
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  const off = (a: number) => Math.min(Math.abs(a - hue), 360 - Math.abs(a - hue));
  return `Towards ${HUES[AT.reduce((best, a, i) => (off(a) < off(AT[best]) ? i : best), 0)]}, ${far}%`;
}

/** Kept on the wheel. */
export function onWheel(x: number, y: number): { x: number; y: number } {
  const k = Math.max(1, Math.hypot(x, y));
  const r = (v: number) => Math.round((v / k) * 1000) / 1000 || 0;
  return { x: r(x), y: r(y) };
}

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

export function Wheel({ label, value, disabled, onDrag, onCommit }: { label: string; value: GradeWheel; disabled?: boolean; onDrag?: (v: GradeWheel) => void; onCommit: (v: GradeWheel) => void }) {
  const { shown, move, commit } = useDrag(value, onDrag, onCommit);
  const from = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    from.current = { px: e.clientX, py: e.clientY, x: shown.x, y: shown.y };
  };
  // the dot moves as far as the pointer does, from where it was: a press alone never makes it jump
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const f = from.current;
    if (!f) return;
    const r = (e.currentTarget.clientWidth || 1) / 2;
    const k = e.shiftKey ? 0.2 : 1; // Shift: finer
    move({ ...shown, ...onWheel(f.x + ((e.clientX - f.px) / r) * k, f.y - ((e.clientY - f.py) / r) * k) });
  };
  const up = () => {
    if (from.current) commit();
    from.current = null;
  };
  const key = (e: KeyboardEvent) => {
    const a = ARROWS[e.key];
    if (disabled || e.altKey || e.metaKey || e.ctrlKey || (!a && e.key !== "Home")) return;
    e.preventDefault();
    e.stopPropagation();
    const k = e.shiftKey ? 5 * STEP : STEP;
    move({ ...shown, ...(a ? onWheel(shown.x + a[0] * k, shown.y + a[1] * k) : { x: 0, y: 0 }) }, true);
  };
  return (
    <div className="wheel">
      <div
        className="wheel-disc"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`${label}, colour`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.hypot(shown.x, shown.y) * 100)}
        aria-valuetext={wheelWords(shown.x, shown.y)}
        aria-disabled={disabled || undefined}
        title="Drag to add a colour. Double-click for none."
        style={{ "--x": shown.x, "--y": shown.y } as CSSProperties}
        onPointerDown={down}
        onPointerMove={drag}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={() => {
          if (disabled || (!shown.x && !shown.y)) return;
          move({ ...shown, x: 0, y: 0 });
          commit();
        }}
        onKeyDown={key}
        onBlur={commit}
      >
        <span className="wheel-dot" />
      </div>
      <span className="wheel-name">{label}</span>
      <Slider
        label={`${label}, brightness`}
        title="Brightness"
        value={shown.level}
        min={-100}
        max={100}
        step={1}
        disabled={disabled}
        onChange={(level) => onDrag?.({ ...value, level })}
        onCommit={(level) => onCommit({ ...value, level })}
      />
    </div>
  );
}

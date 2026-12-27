/** A curve drawn by hand: dark at the left, bright at the right; or, `round`, every hue from left to right, moved up or down from the middle. Press it for a new point, drag one, double-click to take it away. With the keys: Enter adds one, the arrows move it, Delete takes it away. */
import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { addPoint, curveAt, CURVE_GAP, hueCurveAt, movePoint, NO_HUES, removePoint, STRAIGHT, type Point } from "../../lib/gradeCurve";
import type { CurveName, HueCurveName } from "../../api/types";
import { useDrag } from "./useDrag";

const W = 332;
const H = 240;
/** how near a press is to a point to take hold of it, in the box's own units */
const NEAR = 14;
const STEP = 0.01;
const LINE = 84;

export function CurveBox({ name, label, value, round = false, disabled, onDrag, onCommit }: { name: CurveName | HueCurveName; round?: boolean; label: string; value: Point[] | undefined; disabled?: boolean; onDrag?: (v: Point[]) => void; onCommit: (v: Point[]) => void }) {
  const { shown, move, commit } = useDrag<Point[]>(value ?? (round ? NO_HUES : STRAIGHT), onDrag, onCommit);
  const box = useRef<SVGSVGElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  const line = (x: number) => (round ? hueCurveAt(shown, x) : curveAt(shown, x));
  const at = (e: { clientX: number; clientY: number }): Point => {
    const r = box.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / (r.width || 1), 1 - (e.clientY - r.top) / (r.height || 1)];
  };
  const near = ([x, y]: Point) => {
    const far = shown.map((p) => Math.hypot((p[0] - x) * W, (p[1] - y) * H));
    const i = far.indexOf(Math.min(...far));
    return far[i] <= NEAR ? i : null;
  };
  const focus = (i: number) => window.requestAnimationFrame(() => box.current?.querySelectorAll<SVGElement>('[role="slider"]')[i]?.focus());
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    const p = at(e);
    let i = near(p);
    if (i === null) {
      const edge = round ? 0 : CURVE_GAP;
      const made = addPoint(shown, Math.min(1 - edge, Math.max(edge, p[0])), Math.min(1, Math.max(0, p[1])), round);
      if (!made) return;
      move(made.points);
      i = made.at;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setHeld(i);
    focus(i);
  };
  const drag = (e: PointerEvent<SVGSVGElement>) => held !== null && move(movePoint(shown, held, ...at(e), round));
  const up = () => {
    if (held === null) return;
    setHeld(null);
    commit();
  };
  const drop = (i: number) => {
    const next = removePoint(shown, i, round);
    if (next === shown) return;
    move(next);
    commit();
    focus(Math.max(0, i - 1));
  };
  // a press holds the pointer for the whole box, so the point under it is found again
  const twice = (e: MouseEvent) => {
    const i = disabled ? null : near(at(e));
    if (i !== null) drop(i);
  };
  const key = (e: KeyboardEvent, i: number) => {
    const a = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, Point>)[e.key];
    const gone = e.key === "Delete" || e.key === "Backspace";
    if (disabled || e.altKey || e.metaKey || e.ctrlKey || (!a && !gone && e.key !== "Enter")) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Enter") {
      // a new one halfway to the next (from the last: to the one before)
      const k = i === shown.length - 1 ? i - 1 : i;
      const x = (shown[k][0] + shown[k + 1][0]) / 2;
      const made = addPoint(shown, x, line(x), round);
      if (!made) return;
      move(made.points, true);
      return focus(made.at);
    }
    if (gone) return drop(i);
    const k = e.shiftKey ? 5 * STEP : STEP;
    move(movePoint(shown, i, shown[i][0] + a[0] * k, shown[i][1] + a[1] * k, round), true);
  };
  const d = Array.from({ length: LINE }, (_, i) => i / (LINE - 1)).map((x) => `${(x * W).toFixed(1)} ${((1 - line(x)) * H).toFixed(1)}`).join("L");
  return (
    <svg ref={box} className="curve-box" data-curve={name} data-round={round || undefined} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`${label} curve`} aria-disabled={disabled || undefined} onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={up} onDoubleClick={twice}>
      <path className="curve-grid" d={`M${W / 4} 0V${H}M${W / 2} 0V${H}M${(W * 3) / 4} 0V${H}M0 ${H / 4}H${W}M0 ${H / 2}H${W}M0 ${(H * 3) / 4}H${W}`} />
      <path className="curve-straight" d={round ? `M0 ${H / 2}H${W}` : `M0 ${H}L${W} 0`} />
      <path className="curve-line" d={`M${d}`} />
      {shown.map((p, i) => (
        <circle
          key={i}
          className="curve-point"
          cx={p[0] * W}
          cy={(1 - p[1]) * H}
          r={5}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={`Point ${i + 1} of ${shown.length}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(p[1] * 100)}
          aria-valuetext={round ? `Hue ${Math.round(p[0] * 360)}°, ${Math.round((p[1] - 0.5) * 200)}` : `${Math.round(p[0] * 100)}% to ${Math.round(p[1] * 100)}%`}
          onKeyDown={(e) => key(e, i)}
          onBlur={() => held === null && commit()}
        />
      ))}
    </svg>
  );
}

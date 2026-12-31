/** An area's shape on the picture: drag it to move it, its edges to size it, the knob above it to turn it. With the keys: the arrows, on the shape or a knob. */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { Area } from "../../api/types";
import { goneBy, inShape, moveTo, sizeTo, turnTo } from "../../lib/areas";
import { shownNow } from "../../lib/grading";
import { djNow, pictureSize } from "../../lib/liveColour";
import type { Shaping } from "../../lib/useColourStage";
import { useDrag } from "./useDrag";

/** from the top edge to the knob that turns it */
const ARM = 26;
const FAR = 4000;
/** `dj`: where the DJ is in it, when an area follows them */
interface Box { x: number; y: number; w: number; h: number; dj: [number, number] | null }
type Grip = { kind: "move"; dx: number; dy: number } | { kind: "size"; across: number; down: number } | { kind: "turn" };

/** Where the picture on screen is, inside `layer`: it moves with a zoom and with the window. */
function usePicture(layer: React.RefObject<HTMLDivElement | null>): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    let raf = 0;
    let was = "";
    const look = () => {
      raf = requestAnimationFrame(look);
      const canvas = shownNow()?.canvas;
      const video = canvas?.previousElementSibling;
      const on = layer.current?.getBoundingClientRect();
      const r = video?.getBoundingClientRect();
      let now: Box | null = null;
      if (on && canvas && r?.width && video instanceof HTMLVideoElement && video.videoWidth) {
        const size = pictureSize(video);
        const k = Math.min(r.width / size.w, r.height / size.h);
        const [w, h] = [size.w * k, size.h * k];
        now = { x: r.left - on.left + (r.width - w) / 2, y: r.top - on.top + (r.height - h) / 2, w, h, dj: djNow(canvas) };
      }
      const is = JSON.stringify(now);
      if (is !== was) setBox(now);
      was = is;
    };
    look();
    return () => cancelAnimationFrame(raf);
  }, [layer]);
  return box;
}

export function AreaShape({ area, onDrag, onCommit }: Shaping) {
  const layer = useRef<HTMLDivElement>(null);
  const box = usePicture(layer);
  const { shown: put, move, commit } = useDrag<Area>(area, onDrag, onCommit);
  // drawn where it has gone with the DJ, kept where it was put
  const [gx, gy] = goneBy(put, box?.dj ?? null);
  const a = { ...put, x: put.x + gx, y: put.y + gy };
  const grip = useRef<Grip | null>(null);
  const corner = a.shape === "oval" ? Math.SQRT1_2 : 1;
  const svg = useRef<SVGSVGElement>(null);
  const at = (e: PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const take = (e: PointerEvent, make: (x: number, y: number) => Grip) => {
    if (e.button !== 0 || !box) return;
    e.stopPropagation();
    grip.current = make(...at(e));
    svg.current?.setPointerCapture?.(e.pointerId);
  };
  const drag = (e: PointerEvent) => {
    const g = grip.current;
    if (!g || !box) return;
    const [x, y] = at(e);
    const [across, down] = inShape(a, box, x, y);
    if (g.kind === "move") move(moveTo(put, (x - g.dx) / box.w - gx, (y - g.dy) / box.h - gy));
    else if (g.kind === "size") {
      const k = 2 / (g.across && g.down ? corner : 1); // an oval's corners are inside its box
      move(sizeTo(put, g.across ? (k * Math.abs(across)) / box.w : a.w, g.down ? (k * Math.abs(down)) / box.h : a.h));
    }
    else move(turnTo(put, a.angle + (Math.atan2(across, -down) * 180) / Math.PI));
  };
  const drop = () => {
    if (!grip.current) return;
    grip.current = null;
    commit();
  };
  const keys = (e: KeyboardEvent, to: (dx: number, dy: number) => Area) => {
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (!d || e.altKey || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    const k = e.shiftKey ? 5 : 1;
    move(to(d[0] * k, d[1] * k), true);
  };
  const gradient = a.shape === "gradient";
  const [rx, ry] = box ? [(a.w * box.w) / 2, (a.h * box.h) / 2] : [0, 0];
  const soft = a.soft / 100;
  const outline = (k: number, className: string) =>
    a.shape === "oval" ? <ellipse className={className} rx={rx * k} ry={ry * k} /> : <rect className={className} x={-rx * k} y={-ry * k} width={2 * rx * k} height={2 * ry * k} />;
  const line = (y: number, className: string) => <path className={className} d={`M${-FAR} ${y}H${FAR}`} />;
  // the first of each kind takes the keys
  const sides: [number, number][] = gradient ? [[0, 1], [0, -1]] : [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
  const percent = (v: number) => Math.round(v * 100);
  const top = gradient ? 0 : -ry;
  return (
    <div className="area-layer" ref={layer}>
      {box && (
        <svg ref={svg} className="area-shape" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} viewBox={`0 0 ${box.w} ${box.h}`} role="group" aria-label="The area on the picture" onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop}>
          <g transform={`translate(${a.x * box.w} ${a.y * box.h}) rotate(${a.angle})`}>
            {gradient ? (
              <>
                {[-ry, 0, ry].map((y) => <g key={y}>{line(y, "area-under")}</g>)}
                {line(0, "area-line")}
                {line(-ry, "area-soft")}
                {line(ry, "area-soft")}
              </>
            ) : (
              <>
                {outline(1, "area-under")}
                {soft > 0.02 && outline(1 - soft, "area-soft")}
                {soft > 0.02 && outline(1 + soft, "area-soft")}
                {outline(1, "area-line")}
              </>
            )}
            <path className="area-under" d={`M0 ${top}V${top - ARM}`} />
            <path className="area-line" d={`M0 ${top}V${top - ARM}`} />
            {/* room to take hold of a handle: outside the shape, so a small area can still be moved */}
            {[...sides.map(([across, down], i) => ({ i, grip: { kind: "size", across, down } as Grip, x: across * rx * (across && down ? corner : 1), y: down * ry * (across && down ? corner : 1) })), { i: -1, grip: { kind: "turn" } as Grip, x: 0, y: top - ARM }].map((h) => (
              <circle key={h.i} className="area-hit" cx={h.x} cy={h.y} r={12} aria-hidden="true" onPointerDown={(e) => take(e, () => h.grip)} />
            ))}
            {/* a gradient is taken by its middle line: the rest of the picture stays free */}
            <rect
              className="area-body"
              x={gradient ? -FAR : -rx}
              y={gradient ? -8 : -ry}
              width={gradient ? 2 * FAR : 2 * rx}
              height={gradient ? 16 : 2 * ry}
              role="slider"
              tabIndex={0}
              aria-label="Move the area"
              aria-valuemin={-50}
              aria-valuemax={150}
              aria-valuenow={percent(a.x)}
              aria-valuetext={`${percent(a.x)}% across, ${percent(a.y)}% down`}
              onPointerDown={(e) => take(e, (x, y) => ({ kind: "move", dx: x - a.x * box.w, dy: y - a.y * box.h }))}
              onKeyDown={(e) => keys(e, (dx, dy) => moveTo(put, put.x + dx * 0.01, put.y + dy * 0.01))}
              onBlur={() => !grip.current && commit()}
            />
            {sides.map(([across, down], i) => {
              const both = across && down;
              const named = !both && (gradient ? i === 0 : i < 2);
              const wide = !!across;
              return (
                <circle
                  key={`${across} ${down}`}
                  className="area-knob"
                  cx={across * rx * (both ? corner : 1)}
                  cy={down * ry * (both ? corner : 1)}
                  r={both ? 4 : 6}
                  {...(named
                    ? { role: "slider", tabIndex: 0, "aria-label": gradient ? "How long the fade is" : wide ? "Width" : "Height", "aria-valuemin": 2, "aria-valuemax": 300, "aria-valuenow": percent(wide ? a.w : a.h) }
                    : { "aria-hidden": true })}
                  onPointerDown={(e) => take(e, () => ({ kind: "size", across, down }))}
                  onKeyDown={(e) => named && keys(e, (dx, dy) => sizeTo(put, a.w + (wide ? (dx - dy) * 0.02 : 0), a.h + (wide ? 0 : (dx - dy) * 0.02)))}
                  onBlur={() => !grip.current && commit()}
                />
              );
            })}
            <circle className="area-knob" cy={top - ARM} r={6} role="slider" tabIndex={0} aria-label="Turn the area" aria-valuemin={-180} aria-valuemax={180} aria-valuenow={a.angle} aria-valuetext={`${a.angle} degrees`} onPointerDown={(e) => take(e, () => ({ kind: "turn" }))} onKeyDown={(e) => keys(e, (dx, dy) => turnTo(put, a.angle + dx + dy))} onBlur={() => !grip.current && commit()} />
          </g>
        </svg>
      )}
    </div>
  );
}

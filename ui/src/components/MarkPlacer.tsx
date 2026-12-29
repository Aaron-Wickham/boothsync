/** The watermark over the frame while it is placed: drag it, drag a corner to size it, arrow keys to nudge it. */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { watermarkUrl } from "../api/client";
import type { VideoView, Watermark } from "../api/types";
import { boxOf, dragged, inSight, percentOf, snapped, type Box, type Corner } from "../lib/watermark";
import { plainNumber } from "../lib/videoRecipe";
import { useLayer } from "../ui/layers";
import { useBlurCancel } from "./useWindowDrag";

const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];
/** how close, on the screen, a drag comes before it snaps */
const NEAR = 7;
const KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function MarkPlacer({ mark, view, disabled, onPlace }: { mark: Watermark; view: VideoView; disabled?: boolean; onPlace: (b: Box) => void }) {
  const f = view.made;
  const frame = useRef<HTMLDivElement>(null);
  const from = useRef<{ x: number; y: number; k: number; box: Box; corner: Corner | null } | null>(null);
  const [live, setLive] = useState<{ box: Box; lines: { x: number[]; y: number[] } } | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const cancel = () => {
    from.current = null;
    setLive(null);
  };
  useLayer(!!live, cancel); // Esc puts it back
  useBlurCancel(!!live, cancel);
  const box = live?.box ?? boxOf(mark, view);
  if (!box) return null;
  const pct = (v: number, of: number) => `${(100 * v) / of}%`;
  const at = { left: pct(box.x, f.w), top: pct(box.y, f.h), width: pct(box.w, f.w), height: pct(box.h, f.h) };

  const down = (corner: Corner | null) => (e: PointerEvent<HTMLElement>) => {
    if (disabled || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const wide = frame.current?.getBoundingClientRect().width || f.w;
    from.current = { x: e.clientX, y: e.clientY, k: f.w / wide, box, corner };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = from.current;
    if (!d) return;
    const dx = (e.clientX - d.x) * d.k;
    const dy = (e.clientY - d.y) * d.k;
    if (d.corner) return setLive({ box: inSight(dragged(d.box, d.corner, dx, dy, mark, f), f), lines: { x: [], y: [] } });
    const s = snapped({ ...d.box, x: d.box.x + dx, y: d.box.y + dy }, f, NEAR * d.k);
    setLive({ ...s, box: inSight(s.box, f) });
  };
  const up = () => {
    from.current = null;
    if (live) onPlace(live.box);
    setLive(null);
  };
  const nudge = (e: KeyboardEvent) => {
    const k = KEYS[e.key];
    if (!k || disabled || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    const by = e.shiftKey ? 10 : 1;
    onPlace(inSight({ ...box, x: box.x + k[0] * by, y: box.y + k[1] * by }, f));
  };
  return (
    <div ref={frame} className="mark-layer">
      <div className="mark-clip">
        {gone !== mark.image && <img src={watermarkUrl(mark.image)} alt="" draggable={false} style={{ ...at, opacity: mark.opacity / 100 }} onError={() => setGone(mark.image)} />}
      </div>
      {live?.lines.x.map((x) => <span key={`x${x}`} className="mark-line down" style={{ left: pct(x, f.w) }} />)}
      {live?.lines.y.map((y) => <span key={`y${y}`} className="mark-line across" style={{ top: pct(y, f.h) }} />)}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- dragged and moved with the arrow keys: no role is for a thing placed in two directions */}
      <div
        className="mark-box"
        role="group"
        tabIndex={disabled ? -1 : 0}
        aria-label={`Watermark, ${plainNumber(percentOf(box, mark))}%, ${box.x} across, ${box.y} down. Arrow keys move it.`}
        data-moving={!!live || undefined}
        style={at}
        onPointerDown={down(null)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onKeyDown={nudge}
      >
        {CORNERS.map((c) => (
          <span key={c} className={`mark-corner ${c}`} aria-hidden="true" onPointerDown={down(c)} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel} />
        ))}
      </div>
    </div>
  );
}

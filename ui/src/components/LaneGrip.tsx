/**
 * A row's bottom edge in the names' column: drag it to make that row taller or shorter (a 6px strip; the edge stays
 * under the pointer), or focus it and use ↑ ↓; a double-click puts the row back to its default.
 *
 * A drag writes the row's height straight to the timeline's CSS variable, with no React render per move, and
 * `onChange` gets the final height once, on release.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampRow, ROW_PX } from "../lib/laneSizes";

const KEY_STEP = 4;

interface Props {
  name: string;
  /** the row's height now (px) */
  px: number;
  /** the CSS variable the row's head and track take their height from */
  cssVar: string;
  /** the new height; null: back to the default */
  onChange: (px: number | null) => void;
}

interface Drag {
  y: number;
  from: number;
  last: number;
  timeline: HTMLElement;
  /** the names' column, held at its height so a row that shrinks never scrolls the rows away from the pointer */
  heads: HTMLElement | null;
}

const letGo = (d: Drag) => {
  if (d.heads) d.heads.style.minHeight = "";
  document.body.classList.remove("ws-dragging-y");
};

export function LaneGrip({ name, px, cssVar, onChange }: Props) {
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  // unmounted mid-drag (a step change, a camera removed): the page's cursor and the held column go with it
  useEffect(() => () => {
    if (drag.current) letGo(drag.current);
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const timeline = e.currentTarget.closest<HTMLElement>(".timeline");
    if (!timeline) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const heads = timeline.querySelector<HTMLElement>(".tl-heads");
    if (heads) heads.style.minHeight = `${heads.offsetHeight}px`;
    drag.current = { y: e.clientY, from: px, last: px, timeline, heads };
    setDragging(true);
    document.body.classList.add("ws-dragging-y");
  };
  const show = (d: Drag, h: number) => {
    if (h === d.last) return;
    d.last = h;
    d.timeline.style.setProperty(cssVar, `${h}px`);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) show(d, clampRow(d.from + e.clientY - d.y));
  };
  const end = (keep: boolean) => (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!keep) show(d, d.from);
    drag.current = null;
    letGo(d);
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    if (d.last !== d.from) onChange(d.last);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's ↑ ↓ jump between edges
    onChange(clampRow(px + (e.key === "ArrowDown" ? KEY_STEP : -KEY_STEP)));
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={`${name} row height`}
      aria-orientation="horizontal"
      aria-valuenow={px}
      aria-valuemin={ROW_PX.min}
      aria-valuemax={ROW_PX.max}
      aria-valuetext={`${px} pixels`}
      title={`${name} height (drag, or ↑ ↓; double-click to reset)`}
      className="lane-grip"
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end(true)}
      onPointerCancel={end(false)}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(null)}
    />
  );
}

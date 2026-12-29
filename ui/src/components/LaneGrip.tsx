/**
 * A row's bottom edge in the names' column: drag it to make that row taller or shorter (a 6px strip; the edge stays
 * under the pointer), or focus it and use ↑ ↓; a double-click puts the row back to its default.
 *
 * A drag writes the row's height straight to the timeline's CSS variable, with no React render per move, and
 * `onChange` gets the final height once, on release. Esc, or a window that loses focus, puts it back.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampRow, ROW_PX } from "../lib/laneSizes";
import { useWindowDrag } from "./useWindowDrag";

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

export function LaneGrip({ name, px, cssVar, onChange }: Props) {
  const start = useWindowDrag();
  const change = useRef(onChange);
  change.current = onChange;
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const timeline = e.currentTarget.closest<HTMLElement>(".timeline");
    if (!timeline) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    // the names' column is held at its height, so a row that shrinks never scrolls the rows away from the pointer
    const heads = timeline.querySelector<HTMLElement>(".tl-heads");
    if (heads) heads.style.minHeight = `${heads.offsetHeight}px`;
    const y = e.clientY;
    let last = px;
    const show = (h: number) => {
      if (h === last) return;
      last = h;
      timeline.style.setProperty(cssVar, `${h}px`);
    };
    setDragging(true);
    document.body.classList.add("ws-dragging-y");
    start({
      pointerId: e.pointerId,
      move: (ev) => show(clampRow(px + ev.clientY - y)),
      up: () => {
        if (last !== px) change.current(last);
      },
      cancel: () => show(px),
      // unmounted mid-drag (a step change, a camera removed) too: the page's cursor and the held column go with it
      end: () => {
        if (heads) heads.style.minHeight = "";
        document.body.classList.remove("ws-dragging-y");
        setDragging(false);
      },
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's ↑ ↓ jump between edges
    onChange(clampRow(px + (e.key === "ArrowDown" ? KEY_STEP : -KEY_STEP)));
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a separator with the focus is a control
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
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange(null)}
    />
  );
}

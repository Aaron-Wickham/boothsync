/** A 360 picture under the hand: dragged, moved with the arrow keys, zoomed with the wheel or + and -, and aimed on its strip. */
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { SphereView } from "../api/types";
import { dragged, nudged, STRIP_PART, zoomed } from "../lib/sphere";
import { useWindowDrag } from "./useWindowDrag";

/** This much scrolling is one step of Width. */
const WHEEL_STEP = 80;
const WHEEL_GAP_MS = 220;

export interface Aimed {
  /** nothing can be aimed now */
  off: boolean;
  /** the picture's shape */
  aspect: number;
  /** a drag starts: the view on screen */
  grab: () => SphereView | null;
  /** where it looks under the hand */
  show: (view: SphereView) => void;
  /** let go */
  commit: () => void;
  /** taken away: nothing changed */
  cancel: () => void;
  /** by a key or the wheel */
  step: (to: (v: SphereView) => SphereView) => void;
  /** the DJ is being picked: a click says where they are (0 to 1 across and down), Enter the middle, Esc stops; null when not */
  pick?: ((at: { x: number; y: number } | null) => void) | null;
}

export function useAimHand(aimed: Aimed) {
  const live = useRef(aimed);
  live.current = aimed;
  const startDrag = useWindowDrag();
  const [grabbing, setGrabbing] = useState(false);
  const drag = { up: () => live.current.commit(), cancel: () => live.current.cancel() };

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    const { off, aspect, grab } = live.current;
    if (off || e.button !== 0) return;
    const box = e.currentTarget.getBoundingClientRect();
    const [x, y] = [e.clientX, e.clientY];
    if (live.current.pick) return void (box.width && live.current.pick({ x: (x - box.left) / box.width, y: (y - box.top) / box.height }));
    const from = box.width ? grab() : null;
    if (!from) return;
    setGrabbing(true);
    startDrag({ ...drag, move: (m) => live.current.show(dragged(from, aspect, (m.clientX - x) / box.width, (m.clientY - y) / box.height)), end: () => setGrabbing(false) });
  };
  const onLook = (e: PointerEvent<HTMLElement>) => {
    if (live.current.off || e.button !== 0) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const from = box.width ? live.current.grab() : null;
    if (!from) return;
    const look = (m: { clientX: number; clientY: number }) =>
      live.current.show(nudged({ ...from, yaw: 0, pitch: 0 }, ((m.clientX - box.left) / box.width) * 360 - 180, (0.5 - (m.clientY - box.top) / box.height) * 180 * STRIP_PART));
    look(e);
    startDrag({ ...drag, move: look });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (live.current.off || e.metaKey || e.ctrlKey || e.altKey) return;
    const { pick } = live.current;
    if (pick && (e.key === "Enter" || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
      return pick(e.key === "Enter" ? { x: 0.5, y: 0.5 } : null);
    }
    const by = e.shiftKey ? 10 : 2;
    const turn = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, by], ArrowDown: [0, -by] }[e.key];
    const zoom = e.key === "+" || e.key === "=" ? -1 : e.key === "-" ? 1 : 0;
    if (!turn && !zoom) return;
    e.preventDefault();
    e.stopPropagation(); // ← → move the playhead elsewhere
    live.current.step((v) => (turn ? nudged(v, turn[0], turn[1]) : zoomed(v, zoom as 1 | -1)));
  };
  // a wheel listener of its own: React's can't keep the page from scrolling
  const [el, ref] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!el) return;
    let [sum, at] = [0, 0];
    const onWheel = (e: WheelEvent) => {
      if (live.current.off) return;
      e.preventDefault();
      if (e.timeStamp - at < WHEEL_GAP_MS) return;
      // a pinch says less than a scroll
      sum += e.ctrlKey ? e.deltaY * 8 : e.deltaMode ? e.deltaY * 30 : e.deltaY;
      if (Math.abs(sum) < WHEEL_STEP) return;
      const by = sum > 0 ? 1 : -1;
      live.current.step((v) => zoomed(v, by));
      [sum, at] = [0, e.timeStamp];
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el]);
  return { grabbing, onLook, picture: { ref, onPointerDown, onKeyDown } };
}

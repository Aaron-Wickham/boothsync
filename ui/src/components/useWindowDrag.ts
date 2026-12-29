import { useCallback, useEffect, useRef } from "react";
import { EDGE_PAN_PX } from "../lib/songMapEdit";
import type { View } from "../lib/timeline";
import { dragLayer } from "../ui/layers";

export interface WindowDrag {
  /** every pointermove while the drag lasts */
  move?: (e: PointerEvent) => void;
  /** the pointer was let go: the drag counts */
  up?: (e: PointerEvent) => void;
  /** the drag was taken away (Esc, pointercancel, the window lost focus, the component went away): nothing is applied */
  cancel?: () => void;
  /** after either: put back whatever the drag changed while it ran */
  end?: (cancelled: boolean) => void;
  /**
   * Near the view's edge: move the view for the `dt` seconds gone by, and answer true to be asked again next frame
   * (`move` is called again too, as the view under a still pointer has changed).
   */
  pan?: (e: PointerEvent, dt: number) => boolean;
  /** only this pointer's events count */
  pointerId?: number;
}

/** A drag a component listens to itself: another app coming to the front takes it away, as Esc does (the release never arrives). */
export function useBlurCancel(dragging: boolean, cancel: () => void): void {
  const live = useRef(cancel);
  live.current = cancel;
  useEffect(() => {
    if (!dragging) return;
    const off = () => live.current();
    window.addEventListener("blur", off);
    return () => window.removeEventListener("blur", off);
  }, [dragging]);
}

/**
 * How far to pan (seconds, back is negative) in the `dt` seconds a pointer has been at `x` px, near an edge of a lane
 * `widthPx` wide: faster further out, up to twice the edge zone. 0 away from the edges.
 */
export function panAtEdge(x: number, widthPx: number, view: View, dt: number): number {
  const out = x < EDGE_PAN_PX ? x - EDGE_PAN_PX : Math.max(0, x - (widthPx - EDGE_PAN_PX));
  const depth = Math.max(-2 * EDGE_PAN_PX, Math.min(2 * EDGE_PAN_PX, out));
  return ((view.end - view.start) / Math.max(1, widthPx)) * depth * dt * 60;
}

/** A frame that came late (the app was busy) pans no further than this many seconds' worth, one that came at once this many. */
const LATE_S = 0.1;
const SOON_S = 0.001;
const FRAME_S = 1 / 60;
/** held while another key does something else; a drag may read them (⌥ snaps differently) */
const HELD = ["Alt", "Shift", "Meta", "Control"];

/**
 * One drag at a time, listened to on the window. Its listeners always come off: on release, on Esc, on pointercancel,
 * when the window loses focus, when a new drag starts and when the component unmounts mid-drag (all but the first as a
 * cancel). While it lasts it is the top layer (ui/layers): no other key acts and no menu opens over it. Returns
 * `start`, which itself returns a function that cancels that drag by hand.
 */
export function useWindowDrag(): (d: WindowDrag) => () => void {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return useCallback((d: WindowDrag) => {
    stop.current?.();
    const mine = (e: PointerEvent) => d.pointerId === undefined || e.pointerId === d.pointerId;
    let over = false; // a drag ends once, however many ways it is told to
    let moved = false;
    let last: PointerEvent | null = null;
    let raf = 0;
    const off = () => {
      over = true;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancelled);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("contextmenu", menu, true);
      offLayer();
      if (stop.current === cancel) stop.current = null;
    };
    const pan = (dt: number, then: number) => {
      raf = 0;
      if (over || !last || !d.pan?.(last, dt)) return;
      raf = requestAnimationFrame((now) => {
        if (over || !last) return;
        d.move?.(last);
        pan(Math.min(LATE_S, Math.max(SOON_S, (now - then) / 1000)), now);
      });
    };
    const move = (e: PointerEvent) => {
      if (!mine(e)) return;
      if (e.button !== 2) moved = true; // a second button going down is a move too, to the browser
      last = e;
      d.move?.(e);
      if (!raf) pan(FRAME_S, performance.now());
    };
    const up = (e: PointerEvent) => {
      if (!mine(e) || over) return;
      off();
      d.up?.(e);
      d.end?.(false);
    };
    function cancel() {
      if (over) return;
      off();
      d.cancel?.();
      d.end?.(true);
    }
    const cancelled = (e: PointerEvent) => {
      if (mine(e)) cancel();
    };
    const key = (e: KeyboardEvent) => {
      if (HELD.includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const menu = (e: MouseEvent) => {
      if (!moved) return cancel(); // a press that became a right-click (ctrl-click): its menu opens
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancelled);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("contextmenu", menu, true);
    const offLayer = dragLayer(cancel);
    stop.current = cancel;
    return cancel;
  }, []);
}

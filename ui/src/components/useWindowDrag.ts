import { useCallback, useEffect, useRef } from "react";

export interface WindowDrag {
  /** every pointermove while the drag lasts */
  move?: (e: PointerEvent) => void;
  /** the pointer was let go: the drag counts */
  up?: (e: PointerEvent) => void;
  /** the drag was taken away (pointercancel, the window lost focus, the component went away): nothing is applied */
  cancel?: () => void;
  /** after either: put back whatever the drag changed while it ran */
  end?: () => void;
  /** only this pointer's events count */
  pointerId?: number;
}

/**
 * One drag at a time, listened to on the window. Its listeners always come off: on release, on pointercancel,
 * when the window loses focus, when a new drag starts and when the component unmounts mid-drag (the last three
 * as a cancel). Returns `start`, which itself returns a function that cancels that drag by hand (Esc).
 */
export function useWindowDrag(): (d: WindowDrag) => () => void {
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return useCallback((d: WindowDrag) => {
    stop.current?.();
    const mine = (e: PointerEvent) => d.pointerId === undefined || e.pointerId === d.pointerId;
    const off = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancelled);
      window.removeEventListener("blur", cancel);
      if (stop.current === cancel) stop.current = null;
    };
    const move = (e: PointerEvent) => {
      if (mine(e)) d.move?.(e);
    };
    let over = false; // a drag ends once, however many ways it is told to
    const up = (e: PointerEvent) => {
      if (!mine(e) || over) return;
      over = true;
      off();
      d.up?.(e);
      d.end?.();
    };
    function cancel() {
      if (over) return;
      over = true;
      off();
      d.cancel?.();
      d.end?.();
    }
    const cancelled = (e: PointerEvent) => {
      if (mine(e)) cancel();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancelled);
    window.addEventListener("blur", cancel);
    stop.current = cancel;
    return cancel;
  }, []);
}

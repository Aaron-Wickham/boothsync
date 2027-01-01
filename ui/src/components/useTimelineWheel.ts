import { useEffect, type RefObject } from "react";
import { wheelPixels, xToTime, type View } from "../lib/timeline";

/** Pinch (ctrl + wheel) deltas are small; a ⌘/⌥ + wheel is a mouse wheel. */
const PINCH_ZOOM = 0.01;
const WHEEL_ZOOM = 0.002;

interface Wheel {
  view: View;
  widthPx: number;
  onZoomAt: (factor: number, t: number) => void;
  onPan: (dt: number) => void;
  /** ⌥ + scroll: every row taller or shorter */
  sizing?: { scaleBy: (factor: number) => void } | null;
}

/**
 * Zoom needs a modifier (pinch is ctrl + wheel on a trackpad), so a plain wheel still scrolls the rows.
 * The listener sits on the whole timeline (heads, ruler and tracks), and any sideways part of a swipe is taken here,
 * so a two-finger swipe over the timeline pans it and never becomes the browser's Back gesture.
 */
export function useTimelineWheel(root: RefObject<HTMLElement | null>, tracks: RefObject<HTMLElement | null>, live: RefObject<Wheel>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // a dialog or menu opened from the timeline (they render inside it) scrolls itself, never the timeline behind
      if (e.target instanceof Element && e.target.closest(".overlay, .menu, .popover")) return;
      const p = live.current;
      const box = tracks.current;
      if (p.widthPx <= 0 || !box) return;
      const dx = wheelPixels(e.deltaX, e.deltaMode, p.widthPx);
      const dy = wheelPixels(e.deltaY, e.deltaMode, p.widthPx);
      const secPerPx = (p.view.end - p.view.start) / p.widthPx;
      if (e.altKey && !e.ctrlKey && !e.metaKey && p.sizing) {
        e.preventDefault();
        if (dy) p.sizing.scaleBy(Math.exp(-dy * WHEEL_ZOOM));
      } else if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        // over the heads, zoom around the tracks' nearest edge
        const x = Math.min(p.widthPx, Math.max(0, e.clientX - box.getBoundingClientRect().left));
        p.onZoomAt(Math.exp(-dy * (e.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM)), xToTime(x, p.view, p.widthPx));
      } else if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        e.preventDefault();
        p.onPan((e.shiftKey && !dx ? dy : dx) * secPerPx);
      } else if (dx !== 0) {
        // mostly vertical with a little sideways drift: scroll the rows ourselves, without the drift
        e.preventDefault();
        el.scrollTop += dy;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [root, tracks, live]);
}

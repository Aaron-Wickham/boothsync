import { useEffect } from "react";

/** True when `el` or an ancestor can still scroll sideways in the swipe's direction. */
export function canScrollX(el: Element | null, dx: number): boolean {
  for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
    if (n.scrollWidth <= n.clientWidth) continue;
    const ox = getComputedStyle(n).overflowX;
    if (ox !== "auto" && ox !== "scroll") continue;
    if (dx < 0 ? n.scrollLeft > 0 : n.scrollLeft + n.clientWidth < n.scrollWidth - 1) return true;
  }
  return false;
}

/**
 * The app never scrolls the page sideways, so a mostly-sideways two-finger swipe that nothing inside can take is
 * dropped instead of becoming the browser's Back / Forward gesture (Chrome also honours `overscroll-behavior-x: none`
 * on the page; this covers browsers that don't). Pinch and modifier wheels are left alone.
 */
export function useNoSwipeBack() {
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      if (canScrollX(e.target instanceof Element ? e.target : null, e.deltaX)) return;
      e.preventDefault();
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);
}

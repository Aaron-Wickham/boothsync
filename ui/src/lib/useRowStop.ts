import { useCallback, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { topLayerOpen } from "../ui/layers";

/**
 * One Tab stop for a timeline row of many marks (Songs, Sections), like the Cuts and Motion rows: Tab lands on the
 * mark last used, else the selected one, else the first; `,` and `.` go to the one before or after. A long set has
 * well over a hundred marks, and the panel comes after them in Tab order.
 */
export function useRowStop() {
  const row = useRef<HTMLDivElement>(null);
  const marks = () => [...(row.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
  const settle = useCallback((to?: HTMLElement | null) => {
    const all = marks();
    const stop = all.find((b) => b === (to ?? document.activeElement)) ?? all.find((b) => b.getAttribute("aria-current")) ?? all[0];
    for (const b of all) b.tabIndex = b === stop ? 0 : -1;
  }, []);
  // the marks come and go with the zoom and the edits: settle again after every render
  useLayoutEffect(() => settle());
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.key !== "," && e.key !== ".") || e.metaKey || e.ctrlKey || e.altKey || topLayerOpen()) return;
    const all = marks();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    e.stopPropagation(); // on Cuts and Motion the same keys step through the cuts
    all[Math.min(all.length - 1, Math.max(0, at + (e.key === "." ? 1 : -1)))].focus();
  };
  return { ref: row, onKeyDown, onFocus: (e: { target: EventTarget }) => settle(e.target as HTMLElement) };
}

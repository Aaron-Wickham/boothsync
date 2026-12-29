import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLocation } from "react-router-dom";
import { useLayer } from "./layers";

/** The app bar's bottom, for an anchor below it: a card there never lies over the steps. */
function barBottom(a: DOMRect): number {
  const bar = document.querySelector(".app-bar")?.getBoundingClientRect();
  return bar && a.top >= bar.bottom ? bar.bottom : 0;
}

/** Under the anchor with right edges lined up, inside the window; over the anchor when there is no room under it; beside it when neither has room. */
export function placePopover(a: DOMRect, p: { width: number; height: number }, barH = barBottom(a)) {
  const left = Math.max(8, Math.min(a.right - p.width, window.innerWidth - p.width - 8));
  const low = window.innerHeight - 8;
  const high = barH + 8;
  const below = a.bottom + 4;
  if (below + p.height <= low) return { top: below, left };
  const above = a.top - 4 - p.height;
  if (above >= high || !barH) return { top: Math.max(high, above), left };
  const beside = a.left - 4 - p.width;
  return { top: Math.max(high, low - p.height), left: beside >= 8 ? beside : left };
}

/**
 * Non-modal panel under its anchor. Esc (through the layer stack), a mousedown outside it and the
 * anchor, or a route change closes it. Needs a router above it.
 */
export function Popover({ anchorRef, open, onClose, label, children, id }: { anchorRef: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; label: string; children: ReactNode; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onClose);
  cb.current = onClose;
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayer(open, () => {
    cb.current();
    anchorRef.current?.focus();
  });

  // the keyboard and a screen reader go in as it opens, and back to the anchor when it closes with them inside
  useEffect(() => {
    if (!open) return;
    const box = ref.current;
    const anchor = anchorRef.current;
    if (box && !box.contains(document.activeElement)) box.focus({ preventScroll: true });
    // by now the box is gone: what had the focus inside it left the focus on the page itself
    return () => {
      if (document.activeElement === document.body) anchor?.focus({ preventScroll: true });
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchorRef.current?.contains(t)) cb.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, anchorRef]);

  const { key } = useLocation();
  const first = useRef(key);
  useEffect(() => {
    if (key === first.current) return;
    first.current = key;
    if (!open) return;
    cb.current();
  }, [key, open]);

  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const a = anchorRef.current?.getBoundingClientRect();
    const p = ref.current?.getBoundingClientRect();
    if (!a || !p) return;
    setPos(placePopover(a, p));
  }, [open, anchorRef]);

  // follow the anchor while open (same pattern as Tour)
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const a = anchorRef.current?.getBoundingClientRect();
      const p = ref.current?.getBoundingClientRect();
      if (!a || !p) return;
      setPos(placePopover(a, p));
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchorRef]);

  // a change made in it can move its anchor (View's layouts): every render checks, and sets only a new place
  // eslint-disable-next-line react-hooks/exhaustive-deps -- every render is the point; the same place sets nothing
  useLayoutEffect(() => {
    const a = open && anchorRef.current?.getBoundingClientRect();
    const p = open && ref.current?.getBoundingClientRect();
    if (!a || !p) return;
    const next = placePopover(a, p);
    setPos((was) => (was && was.top === next.top && was.left === next.left ? was : next));
  });

  if (!open) return null;
  return (
    <div ref={ref} id={id} tabIndex={-1} className="popover ui-popover" role="dialog" aria-label={label} style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : undefined}>
      {children}
    </div>
  );
}

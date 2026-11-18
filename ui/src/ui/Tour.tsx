import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLayer } from "./layers";

export interface TourStep {
  target: string;
  title: string;
  body: string;
}

const key = (id: string) => `setcut:tour:${id}`;
function seen(id: string): boolean {
  try {
    return localStorage.getItem(key(id)) != null;
  } catch {
    return false;
  }
}
function markSeen(id: string) {
  try {
    localStorage.setItem(key(id), "1");
  } catch {
    /* storage unavailable: it may show again next visit */
  }
}

/**
 * Opens once, while unseen, as soon as `auto` holds (default: at once; a screen passes false while the
 * tour's targets aren't on screen yet). `start` replays it any time.
 */
export function useTour(id: string, auto = true): { open: boolean; start: () => void; close: () => void; focusOnOpen: boolean } {
  const [open, setOpen] = useState(() => auto && !seen(id));
  const [focusOnOpen, setFocus] = useState(false);
  const autoOpened = useRef(open);
  useEffect(() => {
    if (!auto || autoOpened.current || seen(id)) return;
    autoOpened.current = true;
    setOpen(true);
  }, [auto, id]);
  const start = useCallback(() => {
    setFocus(true);
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setFocus(false);
    setOpen(false);
  }, []);
  return { open, start, close, focusOnOpen };
}

/** A card next to each step's target. No scrim: the page stays clickable. */
export function Tour({ id, steps, open = true, onClose, focusOnOpen = false }: { id: string; steps: TourStep[]; open?: boolean; onClose: () => void; focusOnOpen?: boolean }) {
  const [i, setI] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const step = steps[i];

  const finish = useCallback(() => {
    markSeen(id);
    setI(0);
    onClose();
  }, [id, onClose]);
  useLayer(open && !!step, finish);

  useLayoutEffect(() => {
    if (!open || !step) return;
    const place = () => {
      const t = document.querySelector(step.target)?.getBoundingClientRect();
      const c = card.current?.getBoundingClientRect();
      const w = c?.width ?? 280;
      const h = c?.height ?? 120;
      if (!t) return setPos({ top: window.innerHeight - h - 16, left: window.innerWidth - w - 16 });
      const below = t.bottom + 8 + h <= window.innerHeight;
      setPos({
        top: below ? t.bottom + 8 : Math.max(8, t.top - h - 8),
        left: Math.max(8, Math.min(t.left, window.innerWidth - w - 8)),
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, step, i]);

  useEffect(() => {
    if (open && focusOnOpen) card.current?.querySelector<HTMLElement>("button.primary, .btn.primary")?.focus();
  }, [open, i, focusOnOpen]);

  if (!open || !step) return null;
  const last = i === steps.length - 1;
  return (
    <div ref={card} className="tour-card" role="dialog" aria-label={step.title} style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : { visibility: "hidden" }}>
      <p className="tour-count muted">
        {i + 1} of {steps.length}
      </p>
      <h3 className="tour-title">{step.title}</h3>
      <p className="tour-body">{step.body}</p>
      <div className="tour-actions">
        <button type="button" className="btn ghost" onClick={finish}>
          Skip tour
        </button>
        <button type="button" className="btn primary" onClick={() => (last ? finish() : setI(i + 1))}>
          {last ? "Done" : "Next"}
        </button>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "./Button";
import { Icon } from "./Icon";
import { useLayer } from "./layers";

type Box = { top: number; left: number; right: number; bottom: number };

/**
 * Where the card goes: beside its target, never on it and, where there is room, not on what sits under it.
 * A target in a side column (a panel) gets the card in the free space next to it; a full-width row gets it
 * above, so the rows under it stay readable; below is the last choice. There it starts at `from`: a timeline row
 * passes where its name ends, so the card never covers the names of the rows round it.
 */
export function placeCard(t: Box, w: number, h: number, vw: number, vh: number, gap = 12, from = t.left): { top: number; left: number } {
  const clampTop = (y: number) => Math.max(8, Math.min(y, vh - h - 8));
  const clampLeft = (x: number) => Math.max(8, Math.min(x, vw - w - 8));
  const narrow = t.right - t.left <= vw / 2;
  if (narrow && t.left - gap - w >= 8 && t.left > vw - t.right) return { top: clampTop(t.top), left: t.left - gap - w };
  if (narrow && t.right + gap + w <= vw - 8 && t.left <= vw - t.right) return { top: clampTop(t.top), left: t.right + gap };
  if (t.top - 8 - h >= 8) return { top: t.top - 8 - h, left: clampLeft(from) };
  if (t.bottom + 8 + h <= vh) return { top: t.bottom + 8, left: clampLeft(from) };
  return { top: clampTop(t.top - 8 - h), left: clampLeft(from) };
}

/** The part of `n` that can be seen: its box cut to every ancestor that scrolls, so the ring never spills past a panel. */
function visibleRect(n: Element): Box | null {
  const r = n.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  let { top, left, right, bottom } = r;
  for (let p = n.parentElement; p && p !== document.body; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (!/(auto|scroll|hidden)/.test(cs.overflowY + cs.overflowX)) continue;
    const c = p.getBoundingClientRect();
    top = Math.max(top, c.top);
    left = Math.max(left, c.left);
    right = Math.min(right, c.right);
    bottom = Math.min(bottom, c.bottom);
  }
  return bottom > top && right > left ? { top, left, right, bottom } : null;
}

export interface TourStep {
  target: string;
  title: string;
  body: string;
}

const key = (id: string) => `boothsync:tour:${id}`;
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

/** A card next to each step's target, with an accent ring round the target so it's plain what the card is about. No scrim: the page stays clickable. */
export function Tour({ id, steps, open = true, onClose, focusOnOpen = false }: { id: string; steps: TourStep[]; open?: boolean; onClose: () => void; focusOnOpen?: boolean }) {
  const [i, setI] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [ring, setRing] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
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
    // bring the target on screen first (no jump when it already is)
    document.querySelector(step.target)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const place = () => {
      const first = document.querySelector(step.target);
      const firstBox = first ? visibleRect(first) : null;
      // the ring wraps every match, so a row's head and its track ring as one row
      const all = [...document.querySelectorAll(step.target)].map(visibleRect).filter((r): r is Box => r !== null);
      if (all.length) {
        const top = Math.min(...all.map((r) => r.top));
        const left = Math.min(...all.map((r) => r.left));
        const right = Math.max(...all.map((r) => r.right));
        const bottom = Math.max(...all.map((r) => r.bottom));
        setRing({ top: top - 4, left: left - 4, width: right - left + 8, height: bottom - top + 8 });
      } else setRing(null);
      // the card sits by the part of the first match you can see (its ring), not by a box cut off by its panel
      // a timeline row is two matches side by side, its name and its track: the card keeps clear of both
      const row = all.length > 1 && all.every((r) => r.top < all[0].bottom && r.bottom > all[0].top);
      const box = row ? { top: Math.min(...all.map((r) => r.top)), left: Math.min(...all.map((r) => r.left)), right: Math.max(...all.map((r) => r.right)), bottom: Math.max(...all.map((r) => r.bottom)) } : firstBox;
      const t = box ? { ...box, bottom: box.bottom + 4, top: box.top - 4 } : null;
      const c = card.current?.getBoundingClientRect();
      const w = c?.width ?? 280;
      const h = c?.height ?? 120;
      if (!t) return setPos({ top: window.innerHeight - h - 16, left: window.innerWidth - w - 16 });
      setPos(placeCard(t, w, h, window.innerWidth, window.innerHeight, 12, row ? all[0].right + 12 : t.left));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    // the page stays clickable: when a target grows or shrinks (a cut selected, a panel opened), the ring follows
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    document.querySelectorAll(step.target).forEach((n) => ro?.observe(n));
    if (ro) ro.observe(document.body);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      ro?.disconnect();
    };
  }, [open, step, i]);

  useEffect(() => {
    if (open && focusOnOpen) card.current?.querySelector<HTMLElement>("button.primary, .btn.primary")?.focus();
  }, [open, i, focusOnOpen]);

  if (!open || !step) return null;
  const last = i === steps.length - 1;
  return (
    <>
      {ring && pos && <div className="tour-ring" aria-hidden="true" style={{ top: `${ring.top}px`, left: `${ring.left}px`, width: `${ring.width}px`, height: `${ring.height}px` }} />}
      <div ref={card} className="tour-card" role="dialog" aria-label={step.title} style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : { visibility: "hidden" }}>
        <IconButton label="Skip tour" title="Skip tour (Esc)" className="tour-skip" onClick={finish}>
          <Icon name="close" />
        </IconButton>
        <h3 className="tour-title">{step.title}</h3>
        <p className="tour-body">{step.body}</p>
        <div className="tour-actions">
          <span className="tour-dots" aria-hidden="true">
            {steps.map((_, k) => (
              <span key={k} className={k === i ? "on" : undefined} />
            ))}
          </span>
          <span className="sr-only">{`Step ${i + 1} of ${steps.length}`}</span>
          <span className="tour-nav">
            {i > 0 && (
              <button type="button" className="btn ghost" onClick={() => setI(i - 1)}>
                Back
              </button>
            )}
            <button type="button" className="btn primary" onClick={() => (last ? finish() : setI(i + 1))}>
              {last ? "Done" : "Next"}
            </button>
          </span>
        </div>
      </div>
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { useWindowDrag } from "../useWindowDrag";

/** Keys settle for this long before they are saved, so a held key is one change (as ui/Slider). */
const SETTLE_MS = 400;

/**
 * A value being moved: drawn at once and told to `onDrag`, saved once when it is let go (or the keys settle). Moved by
 * the pointer it is a window drag from its first move: Esc or a window that loses focus puts it back, and what is left
 * of that press does nothing.
 */
export function useDrag<T>(value: T, onDrag: ((v: T) => void) | undefined, onCommit: (v: T) => void) {
  const [draft, setDraft] = useState<T | null>(null);
  const waiting = useRef<{ v: T } | null>(null);
  const timer = useRef(0);
  const live = useRef({ value, onDrag, onCommit });
  live.current = { value, onDrag, onCommit };
  const start = useWindowDrag();
  /** ends the pointer's drag without a word (it is being saved) */
  const drag = useRef<(() => void) | null>(null);
  /** the press was cancelled and is still down */
  const dead = useRef(false);
  const commit = useCallback((e?: { type: string }) => {
    // a window that loses focus takes it from the control first: the drag is about to be cancelled, not saved
    if (e?.type === "blur" && (drag.current || dead.current)) return;
    const stop = drag.current;
    drag.current = null;
    stop?.();
    window.clearTimeout(timer.current);
    const w = waiting.current;
    waiting.current = null;
    setDraft(null);
    if (w) live.current.onCommit(w.v);
  }, []);
  const move = useCallback((v: T, byKey = false) => {
    if (!byKey) {
      if (dead.current) return;
      if (!drag.current) {
        const before = waiting.current; // keys still settling: a cancel goes back to them
        drag.current = start({
          up: () => commit(),
          cancel: () => {
            if (!drag.current) return;
            drag.current = null;
            dead.current = true;
            const over = () => {
              dead.current = false;
              window.removeEventListener("pointerup", over, true);
              window.removeEventListener("pointerdown", over, true);
            };
            window.addEventListener("pointerup", over, true);
            window.addEventListener("pointerdown", over, true);
            live.current.onDrag?.(before ? before.v : live.current.value);
            waiting.current = before;
            commit();
          },
        });
      }
    }
    waiting.current = { v };
    setDraft(v);
    live.current.onDrag?.(v);
    window.clearTimeout(timer.current);
    if (byKey) timer.current = window.setTimeout(commit, SETTLE_MS);
  }, [commit, start]);
  // gone with a change still settling: it is saved, not lost
  useEffect(() => () => commit(), [commit]);
  return { shown: draft ?? value, move, commit };
}

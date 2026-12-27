import { useCallback, useEffect, useRef, useState } from "react";

/** Keys settle for this long before they are saved, so a held key is one change (as ui/Slider). */
const SETTLE_MS = 400;

/** A value being moved: drawn at once and told to `onDrag`, saved once when it is let go (or the keys settle). */
export function useDrag<T>(value: T, onDrag: ((v: T) => void) | undefined, onCommit: (v: T) => void) {
  const [draft, setDraft] = useState<T | null>(null);
  const waiting = useRef<{ v: T } | null>(null);
  const timer = useRef(0);
  const live = useRef({ onDrag, onCommit });
  live.current = { onDrag, onCommit };
  const commit = useCallback(() => {
    window.clearTimeout(timer.current);
    const w = waiting.current;
    waiting.current = null;
    setDraft(null);
    if (w) live.current.onCommit(w.v);
  }, []);
  const move = useCallback((v: T, byKey = false) => {
    waiting.current = { v };
    setDraft(v);
    live.current.onDrag?.(v);
    window.clearTimeout(timer.current);
    if (byKey) timer.current = window.setTimeout(commit, SETTLE_MS);
  }, [commit]);
  // gone with a change still settling: it is saved, not lost
  useEffect(() => commit, [commit]);
  return { shown: draft ?? value, move, commit };
}

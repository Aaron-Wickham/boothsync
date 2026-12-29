import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useWindowDrag } from "../components/useWindowDrag";

const KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
/** Arrow keys settle for this long before they are saved, so a held key is one change. */
const SETTLE_MS = 400;

interface SliderProps {
  label: string;
  value: number;
  min?: number;
  max: number;
  /** "any": continuous (the timeline's zoom). */
  step?: number | "any";
  /** The value in words, for a screen reader: "8%". */
  text?: string;
  title?: string;
  disabled?: boolean;
  describedBy?: string;
  /** Every step of a drag. */
  onChange?: (v: number) => void;
  /** Once, when it is let go (or the keys settle): what saves a setting. The thumb follows the drag meanwhile. */
  onCommit?: (v: number) => void;
  /** The track is filled up to the thumb: an amount, where 0 is none. */
  fill?: boolean;
}

/**
 * A continuous amount: the timeline's zoom, how strong Motion is. Never for a choice of a few (Segmented). It keeps its
 * own keys while it has focus; a drag gives the focus back on release, so Space plays and the arrows step the playhead.
 * Esc, or a window that loses focus, puts a drag back where it began.
 */
export function Slider({ label, value, min = 0, max, step = "any", text, title, disabled, describedBy, onChange, onCommit, fill }: SliderProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef(0);
  const byKey = useRef(false);
  const live = useRef({ value, onChange, onCommit });
  live.current = { value, onChange, onCommit };
  const start = useWindowDrag();
  /** the pointer is down on it: a blur now is the window losing focus, about to cancel the drag */
  const held = useRef(false);
  /** the drag was cancelled: the browser goes on moving the thumb until the button is up, and none of it counts */
  const dead = useRef(false);
  /** what the drag or the keys came to, not saved yet */
  const waiting = useRef<number | null>(null);

  // the browser's own "change" comes once a drag is let go, wherever the pointer is by then (React's onChange is every
  // step); giving the focus back on release can come just before it, so a blur saves too
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const commit = () => {
      window.clearTimeout(timer.current);
      const v = waiting.current;
      waiting.current = null;
      setDraft(null);
      if (v !== null && v !== live.current.value) live.current.onCommit?.(v);
    };
    const changed = () => {
      if (!live.current.onCommit || dead.current) return;
      waiting.current ??= Number(el.value);
      window.clearTimeout(timer.current);
      if (byKey.current) timer.current = window.setTimeout(commit, SETTLE_MS);
      else commit();
    };
    const blurred = () => void (held.current || commit());
    el.addEventListener("change", changed);
    el.addEventListener("blur", blurred);
    return () => {
      el.removeEventListener("change", changed);
      el.removeEventListener("blur", blurred);
      // gone with a change still settling (another level picked): it is saved, not lost
      window.clearTimeout(timer.current);
      const v = waiting.current;
      waiting.current = null;
      if (v !== null && v !== live.current.value) live.current.onCommit?.(v);
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!KEYS.includes(e.key)) return;
    byKey.current = true;
    dead.current = false;
    e.stopPropagation();
  };
  const onPointerDown = (e: PointerEvent<HTMLInputElement>) => {
    byKey.current = false;
    dead.current = false;
    if (e.button !== 0) return;
    held.current = true;
    const keys = waiting.current; // moved by the keys and not saved yet: a cancel goes back to there
    const from = keys ?? value;
    start({
      up: () => void (held.current = false),
      cancel: () => {
        held.current = false;
        dead.current = true;
        window.clearTimeout(timer.current);
        waiting.current = null;
        setDraft(null);
        if (Number(ref.current?.value) !== from) live.current.onChange?.(from);
        if (keys !== null && keys !== live.current.value) live.current.onCommit?.(keys);
      },
    });
  };
  const shown = draft ?? value;
  const pct = max > min ? ((Math.min(max, Math.max(min, shown)) - min) / (max - min)) * 100 : 0;
  return (
    <input
      ref={ref}
      type="range"
      className={fill ? "slider fill" : "slider"}
      style={fill ? ({ "--at": pct / 100 } as CSSProperties) : undefined}
      aria-label={label}
      aria-valuetext={draft === null ? text : undefined}
      aria-describedby={describedBy}
      title={title}
      min={min}
      max={max}
      step={step}
      value={shown}
      disabled={disabled}
      onInput={onCommit && ((e) => dead.current || setDraft((waiting.current = Number(e.currentTarget.value))))}
      onChange={(e) => dead.current || onChange?.(Number(e.target.value))}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerUp={(e) => {
        held.current = false;
        e.currentTarget.blur();
      }}
    />
  );
}

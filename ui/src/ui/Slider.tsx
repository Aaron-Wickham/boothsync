import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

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
 */
export function Slider({ label, value, min = 0, max, step = "any", text, title, disabled, describedBy, onChange, onCommit, fill }: SliderProps) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef(0);
  const byKey = useRef(false);
  const live = useRef({ value, onCommit });
  live.current = { value, onCommit };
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
      if (!live.current.onCommit) return;
      waiting.current ??= Number(el.value);
      window.clearTimeout(timer.current);
      if (byKey.current) timer.current = window.setTimeout(commit, SETTLE_MS);
      else commit();
    };
    el.addEventListener("change", changed);
    el.addEventListener("blur", commit);
    return () => {
      el.removeEventListener("change", changed);
      el.removeEventListener("blur", commit);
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
    e.stopPropagation();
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
      onInput={onCommit && ((e) => setDraft((waiting.current = Number(e.currentTarget.value))))}
      onChange={(e) => onChange?.(Number(e.target.value))}
      onKeyDown={onKeyDown}
      onPointerDown={() => void (byKey.current = false)}
      onPointerUp={(e) => e.currentTarget.blur()}
    />
  );
}

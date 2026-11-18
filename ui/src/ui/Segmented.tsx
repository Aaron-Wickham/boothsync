import { useRef } from "react";

export interface RadioOption<T> {
  value: T;
  label: string;
  /** tooltip */
  title?: string;
  /** aria-keyshortcuts */
  keyShortcuts?: string;
}

/** `.segmented` radiogroup with arrow-key movement; a choice is applied at once (it commits on release). */
export function Segmented<T extends string | number | boolean | null>({ label, options, value, onChange, disabled, describedBy, size = "md", dataSpace }: { label: string; options: RadioOption<T>[]; value: T; onChange: (v: T) => void; disabled?: boolean; describedBy?: string; size?: "sm" | "md"; dataSpace?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return; // ⌥→ etc. belong to global shortcuts
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const n = (i + d + options.length) % options.length;
    onChange(options[n].value);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  // no option matches ("Mixed"): the first one takes the tab stop, so the group is still reachable
  const none = !options.some((o) => o.value === value);
  return (
    <div className={size === "sm" ? "segmented sm" : "segmented"} role="radiogroup" aria-label={label} aria-describedby={describedBy} ref={ref}>
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          className="btn ghost"
          aria-checked={o.value === value}
          tabIndex={o.value === value || (none && i === 0) ? 0 : -1}
          title={o.title}
          aria-keyshortcuts={o.keyShortcuts}
          data-space={dataSpace}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => move(e, i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

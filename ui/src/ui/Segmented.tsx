import { useRef, type ReactNode } from "react";

export interface RadioOption<T> {
  value: T;
  label: string;
  /** tooltip */
  title?: string;
  /** aria-keyshortcuts */
  keyShortcuts?: string;
  /** this one option can't be chosen (the group says why) */
  disabled?: boolean;
  /** shown before the label (a camera's colour chip, an icon); not part of its name */
  icon?: ReactNode;
  /** something was changed there: a small dot at the label's corner that takes no room, and "Changed" in the tooltip */
  dot?: boolean;
}

/** `.segmented` radiogroup with arrow-key movement; a choice is applied at once (it commits on release). */
export function Segmented<T extends string | number | boolean | null>({
  label,
  options,
  value,
  onChange,
  disabled,
  describedBy,
  size = "md",
  inherited,
}: {
  label: string;
  options: RadioOption<T>[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
  describedBy?: string;
  size?: "sm" | "md";
  /**
   * The value shown is not this row's own choice: it follows a level above (a section following the whole set, a
   * camera following its mount). It is marked quietly, an underline with no fill, so only a value chosen here is
   * ever filled and a row never shows two highlighted states.
   */
  inherited?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return; // ⌥→ etc. belong to global shortcuts
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    let n = i;
    for (let k = 0; k < options.length; k++) {
      n = (n + d + options.length) % options.length;
      if (!options[n].disabled) break;
    }
    if (n === i || options[n].disabled) return;
    onChange(options[n].value);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  // nothing chosen ("Mixed"), or what is chosen is off: the first one that isn't takes the tab stop, so the group is still reachable
  const none = !options.some((o) => o.value === value && !o.disabled);
  const firstOn = options.findIndex((o) => !o.disabled);
  return (
    <div className={`segmented${size === "sm" ? " sm" : ""}${inherited ? " inherited" : ""}`} role="radiogroup" aria-label={label} aria-describedby={describedBy} ref={ref}>
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          className="btn ghost"
          aria-checked={o.value === value}
          tabIndex={(none ? i === firstOn : o.value === value) ? 0 : -1}
          title={o.dot ? [o.title, "Changed"].filter(Boolean).join(" · ") : o.title}
          aria-keyshortcuts={o.keyShortcuts}
          disabled={disabled || o.disabled}
          // the one already chosen has nothing to change, unless it only follows the level above
          onClick={() => (o.value !== value || inherited) && onChange(o.value)}
          onKeyDown={(e) => move(e, i)}
        >
          {o.icon && (
            <span className="seg-icon" aria-hidden="true">
              {o.icon}
            </span>
          )}
          {o.dot ? <span className="seg-dot">{o.label}</span> : o.label}
        </button>
      ))}
    </div>
  );
}

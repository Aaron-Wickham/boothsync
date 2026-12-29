import { useRef, type CSSProperties, type ReactNode } from "react";

export interface TileOption<T> {
  value: T;
  label: string;
  /** a picture or icon over the label; not part of its name */
  icon?: ReactNode;
  /** tooltip */
  title?: string;
  disabled?: boolean;
}

/**
 * A pick-one choice as tiles in a grid, always on screen (never behind a menu): each tile an icon or picture over
 * a name that wraps and is never cut. A radiogroup like `Segmented`: arrows move and choose (← → one tile, ↑ ↓ a
 * row), one tab stop. `value` null: nothing is chosen yet, and no tile is lit.
 */
export function ChoiceTiles<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled,
  describedBy,
  columns = 3,
  className,
}: {
  label: string;
  options: TileOption<T>[];
  value: T | null;
  onChange: (v: T) => void;
  disabled?: boolean;
  describedBy?: string;
  columns?: number;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // nothing chosen, or what is chosen is off: the first tile that isn't takes the tab stop
  const none = !options.some((o) => o.value === value && !o.disabled);
  const firstOn = options.findIndex((o) => !o.disabled);
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return; // ⌥→ and the like belong to the screen's shortcuts
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    let n = i + d;
    // a row step off the grid stays put; a sideways step skips a tile that is off
    while (n >= 0 && n < options.length && options[n].disabled && Math.abs(d) === 1) n += d;
    if (n < 0 || n >= options.length || options[n].disabled) return;
    onChange(options[n].value);
    window.requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[n]?.focus());
  };
  return (
    <div ref={ref} className={className ? `choice-tiles ${className}` : "choice-tiles"} role="radiogroup" aria-label={label} aria-describedby={describedBy} style={{ "--cols": columns } as CSSProperties}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            className="choice-tile"
            title={o.title}
            disabled={disabled || o.disabled}
            tabIndex={(none ? i === firstOn : on) ? 0 : -1}
            onClick={() => !on && onChange(o.value)}
            onKeyDown={(e) => move(e, i)}
          >
            {o.icon && (
              <span className="choice-tile-icon" aria-hidden="true">
                {o.icon}
              </span>
            )}
            <span className="choice-tile-label">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}

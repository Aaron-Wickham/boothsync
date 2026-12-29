import { useId, useRef, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

interface TileLook {
  name: ReactNode;
  /** The whole accessible name, when the words on the tile are not enough. */
  label?: string;
  caption?: string;
  /** An image, a video or an icon. */
  picture?: ReactNode;
  /** The picture's frame: 16:9 (default), or 9:16 for a clip, where it fills the tile. */
  shape?: "wide" | "tall";
  /** On the picture's corner, or after the name when there is no picture. */
  badge?: ReactNode;
  title?: string;
  disabled?: boolean;
  /** The id of more words about it (why it is off). */
  describedBy?: string;
  className?: string;
}

function TileFace({ id, name, caption, picture, badge }: TileLook & { id: string }) {
  const mark = badge != null && <span id={`${id}-badge`} className={picture ? "ui-tile-badge" : undefined}>{badge}</span>;
  return (
    <>
      {picture && (
        <span className="ui-tile-picture">
          {picture}
          {mark}
        </span>
      )}
      <span className="ui-tile-text">
        <span className="ui-tile-name">
          <span id={`${id}-name`}>{name}</span>
          {!picture && mark}
        </span>
        {caption && (
          <span id={`${id}-caption`} className="ui-tile-caption t-caption">
            {caption}
          </span>
        )}
      </span>
    </>
  );
}

/** The tile's name is its name; its caption and badge describe it. */
const naming = (id: string, t: TileLook) => ({
  "aria-label": t.label,
  "aria-labelledby": t.label ? undefined : `${id}-name`,
  "aria-describedby": [t.caption && `${id}-caption`, t.badge != null && `${id}-badge`, t.describedBy].filter(Boolean).join(" ") || undefined,
});
const tileClass = (t: TileLook) => ["ui-tile", t.shape === "tall" && "tall", t.className].filter(Boolean).join(" ");

export interface TileProps extends TileLook {
  onClick: () => void;
  /** Lit or not (the clip that is open); leave out for a tile that only does something. */
  selected?: boolean;
  /** The tile's own icon buttons, on its top right corner. */
  tools?: ReactNode;
}

/** A thing you can press with a picture and a name. For a pick-one choice give `TileGrid` its `options` instead. */
export function Tile({ onClick, selected, tools, ...look }: TileProps) {
  const id = useId();
  return (
    <div className="ui-tile-box">
      <button type="button" className={tileClass(look)} title={look.title} disabled={look.disabled} aria-pressed={selected} onClick={onClick} {...naming(id, look)}>
        <TileFace id={id} {...look} />
      </button>
      {tools && <span className="ui-tile-tools">{tools}</span>}
    </div>
  );
}

export interface TileChoice<T extends string | number> extends TileLook {
  value: T;
  /** Its own icon buttons, on the top right corner (delete one of the user's own). */
  tools?: ReactNode;
  /** On the box around the tile and its tools: what the pointer or the focus arriving there does. */
  box?: HTMLAttributes<HTMLDivElement>;
}
interface GridBase {
  label: string;
  /** The id of the words that explain it (why it is off). */
  describedBy?: string;
  /** px: the narrowest a tile gets before the grid drops a column. */
  min?: number;
  className?: string;
}
interface ChoiceGrid<T extends string | number> extends GridBase {
  options: TileChoice<T>[];
  /** null: nothing is chosen yet, and no tile is lit. */
  value: T | null;
  onChange: (v: T) => void;
  disabled?: boolean;
  children?: undefined;
}
interface PlainGrid extends GridBase {
  /** `Tile`s. */
  children: ReactNode;
  options?: undefined;
}

/**
 * Tiles in as many equal columns as fit. With `options` it is a pick-one choice (a radiogroup): one tab stop, arrows
 * move and choose (left and right one tile, up and down a row). With children it is a named group of `Tile`s.
 */
export function TileGrid<T extends string | number = string>(props: ChoiceGrid<T> | PlainGrid) {
  const { label, describedBy, min = 128, className } = props;
  const cls = className ? `ui-tiles ${className}` : "ui-tiles";
  const style = { "--tile-min": `${min}px` } as CSSProperties;
  if (props.options === undefined) {
    return (
      <div className={cls} style={style} role="group" aria-label={label} aria-describedby={describedBy}>
        {props.children}
      </div>
    );
  }
  return <Choice {...props} cls={cls} style={style} />;
}

function Choice<T extends string | number>({ label, describedBy, options, value, onChange, disabled, cls, style }: ChoiceGrid<T> & { cls: string; style: CSSProperties }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  // nothing chosen, or what is chosen is off: the first tile that isn't takes the tab stop
  const none = !options.some((o) => o.value === value && !o.disabled);
  const firstOn = options.findIndex((o) => !o.disabled);
  const move = (e: KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return; // ⌥→ and the like belong to the screen's shortcuts
    const tiles = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    // the columns are whatever fitted: count the tiles on the first line
    const columns = tiles.filter((t) => t.getBoundingClientRect().top === tiles[0].getBoundingClientRect().top).length;
    const side = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const d = side || (e.key === "ArrowDown" ? columns : e.key === "ArrowUp" ? -columns : 0);
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    let n = i + d;
    // a sideways step skips a tile that is off; a step off the grid stays put
    while (side && options[n]?.disabled) n += d;
    if (!options[n] || options[n].disabled) return;
    onChange(options[n].value);
    tiles[n].focus();
  };
  return (
    <div ref={ref} className={cls} style={style} role="radiogroup" aria-label={label} aria-describedby={describedBy}>
      {options.map((o, i) => {
        const on = o.value === value;
        const tid = `${id}-${i}`;
        const tile = (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={on}
            className={tileClass(o)}
            title={o.title}
            disabled={disabled || o.disabled}
            tabIndex={(none ? i === firstOn : on) ? 0 : -1}
            onClick={() => !on && onChange(o.value)}
            onKeyDown={(e) => move(e, i)}
            {...naming(tid, o)}
          >
            <TileFace id={tid} {...o} />
          </button>
        );
        return o.tools || o.box ? (
          <div key={String(o.value)} {...o.box} className="ui-tile-box">
            {tile}
            {o.tools && <span className="ui-tile-tools">{o.tools}</span>}
          </div>
        ) : (
          tile
        );
      })}
    </div>
  );
}

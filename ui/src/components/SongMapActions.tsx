import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { PART_KINDS } from "../api/types";
import type { AnalysisData, EffectiveDrop, EffectivePart, PartKind } from "../api/types";
import { plural } from "../lib/editPanel";
import { describeError } from "../lib/errors";
import { editCount, kindWord, needsCheck, songName, type Resolved, type Selection } from "../lib/songMap";
import { edits, stepDownbeat, boundaryDragTarget, type Edit } from "../lib/songMapEdit";
import type { SaveState } from "../lib/useSongMapEdits";
import type { ClipUi } from "../lib/useClipBank";
import { dropSpec, rangeSpec } from "../lib/clipBank";
import { ClipAction, clipMenuItem } from "./ClipAction";
import ConfirmDialog from "./ConfirmDialog";
import { NameField, type NameFocus } from "./NameField";
import { useLayer } from "../ui/layers";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { ChoiceTiles } from "../ui/ChoiceTiles";
import { ContextMenu as UiContextMenu, MenuButton, type MenuItem as UiMenuItem } from "../ui/Menu";

const SPLIT_BLOCKED = "Move the playhead into this song to split it.";
const SPLIT_PART_BLOCKED = "Move the playhead into this section to split it.";
const KINDS: PartKind[] = PART_KINDS;
const MOVE_HELP = "Use when the bar lines are a beat off from where the phrase starts.";

/** What the song map's edit controls need. */
export interface EditCtx {
  data: AnalysisData;
  /** no edits: the map is out of date, or there is no beat grid */
  readOnly: boolean;
  /** why (shown beside disabled edit items) */
  blockedText: string;
  onEdit: (e: Edit) => void;
  onPlayFrom: (t: number) => void;
  onRename: (sel: Selection) => void;
  /** the song under the playhead (Split here), or -1 */
  playheadSong: number;
  /** the clip bank, once the screen has one: Add as clip in the drop, range and menu */
  clip?: ClipUi;
  /** the playhead now */
  now: () => number;
  /** off the Drops step: the screen has its own accent, so Make it a drop is a plain button */
  quiet?: boolean;
}

export interface MenuItem {
  label: string;
  run: () => void;
  /** an edit: disabled while the map is read-only */
  edit?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** a stable key (labels can repeat) */
  id?: string;
  /** shown before the label (a camera chip) */
  icon?: ReactNode;
  /** replaces the list in place (with a Back item first), e.g. "Camera ▸" */
  submenu?: MenuItem[];
  /** why the item is disabled, as text under it */
  hint?: string;
  /** the current choice (a ✓ before it) */
  checked?: boolean;
  /** the submenu is a pick-one: it opens as a palette of tiles with this name (e.g. "Section type") */
  tiles?: string;
}

// ---- save state ---------------------------------------------------------------------------------------

/** Saving and Saved for a screen reader; "Not saved" with Try again and Discard, or why a change was refused, over the row (nothing until the first edit). */
export function SaveNote({ save, onRetry, onDiscard }: { save: SaveState; onRetry: () => void; onDiscard: () => void }) {
  if (save.kind === "idle") return null;
  // saving and saved are said, not shown: the change itself is already on the timeline
  if (save.kind === "saving") return <span className="save-state sr-only">Saving…</span>;
  if (save.kind === "saved") return <span className="save-state sr-only">Saved</span>;
  if (save.kind === "rejected") return <span className="tl-head-msg save-state">{save.text}</span>;
  return (
    <span className="tl-head-msg save-state danger-text">
      {save.about ? `${save.about} not saved.` : "Not saved."}{" "}
      <Button variant="danger" size="sm" onClick={onRetry}>
        Try again
      </Button>{" "}
      <Button variant="ghost" size="sm" onClick={onDiscard}>
        Discard
      </Button>
    </span>
  );
}

// ---- menus --------------------------------------------------------------------------------------------

const nudge = (c: EditCtx, item: Resolved, bars: number) => {
  const a = c.data;
  if (item.kind === "drop") {
    const to = stepDownbeat(a.grid, item.drop.t, bars);
    if (to) c.onEdit(edits.moveDrop(a, item.drop, to));
  } else if (item.kind === "boundary") {
    const to = stepDownbeat(a.grid, item.t, bars);
    if (to && boundaryDragTarget(a, item.index, to.t)?.t === to.t) c.onEdit(edits.moveBoundary(a, item.index, to));
  }
};

/** True when [start, end) overlaps a bar start unsure stretch (confirm_bars needs one). */
const contestedIn = (a: AnalysisData, start: number, end: number) => a.grid.contested.some(([s, e]) => s < end && e > start);

/** The range "Move beat 1" acts on, for a part, a range or a bar start unsure stretch. */
export function beatRange(item: Resolved): [number, number] | null {
  if (item.kind === "part") return [item.part.start, item.part.end];
  if (item.kind === "range") return [item.start, item.end];
  if (item.kind === "contested") return [item.span[0], item.span[1]];
  return null;
}

/** The verbs of an item: the strip's context menu and the panel's ⋯ menu. `at`: the pointer time on the songs row. */
export function itemMenu(item: Resolved, c: EditCtx, at?: number): MenuItem[] {
  const a = c.data;
  const shift = (r: [number, number]): MenuItem[] => [
    { label: "Move beat 1 one beat earlier", edit: true, run: () => c.onEdit(edits.shiftBars(r[0], r[1], -1)) },
    { label: "Move beat 1 one beat later", edit: true, run: () => c.onEdit(edits.shiftBars(r[0], r[1], 1)) },
  ];
  switch (item.kind) {
    case "drop":
      return [
        { label: "Remove drop", edit: true, run: () => c.onEdit(edits.removeDrop(a, item.drop)) },
        { label: "Play from 2 bars before", run: () => c.onPlayFrom(item.drop.t) },
        ...(c.clip ? [clipMenuItem(dropSpec(item.drop), c.clip)] : []),
      ];
    case "possible":
      return [{ label: "Make it a drop", edit: true, run: () => c.onEdit(edits.promote(a, item.drop)) }];
    case "song": {
      const del = edits.deleteSong(a, item.index);
      const deleteItem: MenuItem = {
        label: "Delete song",
        edit: true,
        danger: true,
        disabled: !del,
        hint: "A set has at least one song.",
        run: () => del && c.onEdit(del),
      };
      if (at !== undefined)
        return [{ label: "Split here", edit: true, run: () => { const e = edits.splitSong(a, at); if (e) c.onEdit(e); } }, deleteItem];
      return [
        { label: "Rename", edit: true, run: () => c.onRename({ kind: "song", t: item.song.start }) },
        {
          label: "Split here",
          edit: true,
          disabled: c.playheadSong !== item.index,
          run: () => {
            const e = edits.splitSong(a, c.now());
            if (e) c.onEdit(e);
          },
        },
        ...(item.index < a.songs.length - 1
          ? [{ label: "Merge with next", edit: true, run: () => c.onEdit(edits.merge(a.songs[item.index + 1].start)) }]
          : item.index > 0
            ? [{ label: "Merge with previous", edit: true, run: () => c.onEdit(edits.merge(item.song.start)) }]
            : []),
        deleteItem,
      ];
    }
    case "boundary":
      return [{ label: "Merge songs", edit: true, run: () => c.onEdit(edits.merge(item.t)) }];
    case "part":
      return [...partMenu(item.part, c, at), ...shift([item.part.start, item.part.end])];
    case "range":
      return [
        ...shift([item.start, item.end]),
        ...(contestedIn(a, item.start, item.end)
          ? [{ label: "Bar lines are right", edit: true, run: () => c.onEdit(edits.confirmBars(item.start, item.end)) }]
          : []),
      ];
    case "contested":
      return [...shift(item.span), { label: "Bar lines are right", edit: true, run: () => c.onEdit(edits.confirmBars(item.span[0], item.span[1])) }];
    case "unsure":
      return [];
  }
}

/** A section's verbs: Type…, Split here (at `at`, else the playhead), Rename, Delete section. */
function partMenu(p: EffectivePart, c: EditCtx, at?: number): MenuItem[] {
  const a = c.data;
  const t = at ?? c.now();
  const split = t > p.start && t < p.end ? edits.splitPart(a, p, t) : null;
  const del = edits.deletePart(a, p);
  // the panel shows the type as tiles, always in view (PartActions): only the right-click menu, which has no
  // panel beside it, still opens them (as a palette of tiles, never a list of checked items)
  const type: MenuItem[] =
    at === undefined
      ? []
      : [
          {
            label: "Type…",
            edit: true,
            tiles: "Section type",
            run: () => {}, // the tiles open instead
            submenu: KINDS.map((k) => ({
              label: kindWord(k),
              edit: true,
              checked: k === p.kind,
              run: () => k !== p.kind && c.onEdit(edits.setPartKind(p, k)),
            })),
          },
        ];
  return [
    ...type,
    {
      label: "Split here",
      edit: true,
      disabled: !split,
      hint: at === undefined ? SPLIT_PART_BLOCKED : "No bar line inside this section here.",
      run: () => split && c.onEdit(split),
    },
    { label: "Rename", edit: true, run: () => c.onRename({ kind: "part", t: p.start }) },
    {
      label: "Delete section",
      edit: true,
      danger: true,
      disabled: !del,
      hint: "A set has at least one section.",
      run: () => del && c.onEdit(del),
    },
  ];
}

/** The primitive's items: an edit is disabled while the map is read-only; a hint shows only on a disabled item.
 * An item with `tiles` calls `openTiles` instead of opening its submenu (`keep`: the menu stays until the tiles replace it). */
function toUi(items: MenuItem[], readOnly: boolean, openTiles?: (m: MenuItem) => void, keep = false): UiMenuItem[] {
  return items.map((m) => {
    const tiles = !!(m.tiles && m.submenu && openTiles);
    return {
      label: m.label,
      onSelect: tiles ? () => openTiles!(m) : m.run,
      keep: tiles ? keep : undefined,
      disabled: m.disabled || (m.edit && readOnly),
      hint: m.hint && m.disabled ? m.hint : undefined,
      danger: m.danger,
      icon: m.icon,
      submenu: tiles ? undefined : m.submenu && toUi(m.submenu, readOnly),
      checked: m.checked,
    };
  });
}

/** The read-only reason, under the items, when any of them is an edit. */
const readOnlyNote = (items: MenuItem[], readOnly: boolean, reason: string) => (readOnly && items.some((m) => m.edit) ? reason : undefined);

const TILE_COLS = 3;

/** A pick-one submenu as a palette of tiles, 3 to a row; the current one is pressed. Esc, a click outside or a pick closes it. */
function TilePalette({ item, readOnly, onClose, className, style, paletteRef }: { item: MenuItem; readOnly: boolean; onClose: () => void; className: string; style?: CSSProperties; paletteRef?: React.RefObject<HTMLDivElement | null> }) {
  const own = useRef<HTMLDivElement>(null);
  const ref = paletteRef ?? own;
  const close = useRef(onClose);
  close.current = onClose;
  useLayer(true, onClose);
  useEffect(() => {
    const root = ref.current;
    (root?.querySelector<HTMLButtonElement>('[aria-pressed="true"]:not(:disabled)') ?? root?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [ref]);
  const opts = item.submenu ?? [];
  const move = (e: React.KeyboardEvent, i: number) => {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: TILE_COLS, ArrowUp: -TILE_COLS }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const n = i + d;
    if (n >= 0 && n < opts.length) ref.current?.querySelectorAll<HTMLButtonElement>(".tile-pick")[n]?.focus();
  };
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- only keeps a press inside it, and closes when the focus leaves: the tiles are the controls
    <div
      ref={ref}
      className={`menu tile-palette ${className}`}
      style={style}
      role="group"
      aria-label={item.tiles}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => {
        if (!ref.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget) close.current();
      }}
    >
      <div className="tile-grid">
        {opts.map((o, i) => (
          <button
            key={o.id ?? `${o.label}-${i}`}
            type="button"
            className="btn tile-pick"
            aria-pressed={!!o.checked}
            disabled={o.disabled || (o.edit && readOnly)}
            onKeyDown={(e) => move(e, i)}
            onClick={() => {
              onClose();
              o.run();
            }}
          >
            {o.icon}
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Right-click menu on the strip, at the pointer. `Esc` or a click elsewhere closes it. */
export function ContextMenu({ x, y, items, readOnly, reason, onClose, label = "Song map item" }: { x: number; y: number; items: MenuItem[]; readOnly: boolean; reason: string; onClose: () => void; label?: string }) {
  const [tiles, setTiles] = useState<MenuItem | null>(null);
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: Math.max(0, Math.min(x, window.innerWidth - r.width)), y: Math.max(0, Math.min(y, window.innerHeight - r.height)) });
  }, [x, y, tiles]);
  if (tiles)
    return (
      <TilePalette
        item={tiles}
        readOnly={readOnly}
        className="context-menu"
        style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
        paletteRef={ref}
        onClose={() => {
          onClose();
          before?.focus();
        }}
      />
    );
  return <UiContextMenu x={x} y={y} label={label} items={toUi(items, readOnly, setTiles, true)} note={readOnlyNote(items, readOnly, reason)} onClose={onClose} />;
}

/** The ⋯ menu in the panel header: the selected item's verbs. A pick-one submenu opens as tiles under it. */
export function PanelMenu({ items, readOnly, reason, label = "Item actions" }: { items: MenuItem[]; readOnly: boolean; reason: string; label?: string }) {
  const [tiles, setTiles] = useState<MenuItem | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  if (!items.length) return null;
  return (
    <div className="menu-wrap" ref={wrap}>
      <MenuButton label={label} trigger="more" items={toUi(items, readOnly, setTiles)} note={readOnlyNote(items, readOnly, reason)} />
      {tiles && (
        <TilePalette
          item={tiles}
          readOnly={readOnly}
          className=""
          onClose={() => {
            setTiles(null);
            wrap.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
          }}
        />
      )}
    </div>
  );
}

/** Head ⋯ menu items: Undo / Redo (each naming its step), Reset edits…, Free up disk space (its result shows under it, the menu stays open). */
export function useHeadMenuItems(p: {
  undoLabel: string | null;
  redoLabel: string | null;
  onUndo: () => void;
  onRedo: () => void;
  canReset: boolean;
  onReset: () => void;
  onFreeStems: () => Promise<string>;
  readOnly: boolean;
  /** why Free stem cache is unavailable (an analysis is running), or null */
  stemsBlocked: string | null;
}): { items: UiMenuItem[]; onOpen: () => void } {
  const [stemsNote, setStemsNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const free = async () => {
    setBusy(true);
    try {
      setStemsNote(await p.onFreeStems());
    } catch (e) {
      setStemsNote(describeError(e, "Couldn't free the space."));
    } finally {
      setBusy(false);
    }
  };
  const items: UiMenuItem[] = [
    { label: p.undoLabel ? `Undo ${p.undoLabel}` : "Undo", disabled: !p.undoLabel || p.readOnly, onSelect: p.onUndo },
    { label: p.redoLabel ? `Redo ${p.redoLabel}` : "Redo", disabled: !p.redoLabel || p.readOnly, onSelect: p.onRedo },
    { label: "Reset edits…", danger: true, disabled: !p.canReset || p.readOnly, onSelect: p.onReset },
    // "stem cache" is our word, not the DJ's: it frees disk space (the split-out drums, bass and vocals the analysis keeps)
    { label: "Free up disk space", keep: true, disabled: busy || !!p.stemsBlocked, hint: stemsNote ?? p.stemsBlocked ?? undefined, onSelect: () => void free() },
  ];
  // a fresh menu: the last result is not shown again
  return { items, onOpen: () => setStemsNote(null) };
}

/** "Reset song map edits?" (danger, focus on Cancel); confirming restores the empty overrides (undoable). */
export function ResetEditsDialog({ data, onEdit, onClose }: { data: AnalysisData; onEdit: (e: Edit) => void; onClose: () => void }) {
  const n = editCount(data.overrides);
  return (
    <ConfirmDialog
      title="Reset song map edits?"
      confirmLabel="Reset edits"
      tone="danger"
      onConfirm={() => {
        onEdit(edits.reset());
        onClose();
      }}
      onCancel={onClose}
    >
      {`Your ${plural(n, "edit")} (drops, songs, names and bar shifts) ${n === 1 ? "is" : "are"} removed and the map goes back to the analysis. This also clears the drops you confirmed. You can undo this.`}
    </ConfirmDialog>
  );
}

// ---- side panel ---------------------------------------------------------------------------------------

const toStripItem = () => document.querySelector<HTMLElement>('.song-map [aria-current="true"]')?.focus();

function MoveBeat({ label, range, c }: { label: string; range: [number, number]; c: EditCtx }) {
  return (
    <div role="group" aria-label={label} title={MOVE_HELP}>
      <Row label="Beat 1" aligned>
        <span className="btn-row">
          <Button aria-label="One beat earlier" title="One beat earlier" onClick={() => c.onEdit(edits.shiftBars(range[0], range[1], -1))}>
            Earlier
          </Button>
          <Button aria-label="One beat later" title="One beat later" onClick={() => c.onEdit(edits.shiftBars(range[0], range[1], 1))}>
            Later
          </Button>
        </span>
      </Row>
      <span className="sr-only">{MOVE_HELP}</span>
    </div>
  );
}

function Nudges({ item, c }: { item: Resolved; c: EditCtx }) {
  return (
    <Row label="Move a bar" aligned>
      <span className="btn-row">
        <Button aria-label="Move one bar earlier" title="Move one bar earlier (or drag it on the song map)" onClick={() => nudge(c, item, -1)}>
          Earlier
        </Button>
        <Button aria-label="Move one bar later" title="Move one bar later (or drag it on the song map)" onClick={() => nudge(c, item, 1)}>
          Later
        </Button>
      </span>
    </Row>
  );
}

const canConfirmDrop = (d: EffectiveDrop) => needsCheck(d) && !d.off_downbeat && !d.confirmed;

function DropActions({ d, item, c }: { d: EffectiveDrop; item: Resolved; c: EditCtx }) {
  return (
    <>
      <Nudges item={item} c={c} />
      {c.clip && <ClipAction spec={dropSpec(d)} ui={c.clip} />}
      <div className="btn-row">
        {canConfirmDrop(d) && (
          <Button onClick={() => c.onEdit(edits.confirmDrop(c.data, d))}>
            Drop time is right
          </Button>
        )}
        <Button onClick={() => c.onEdit(edits.removeDrop(c.data, d))}>
          Remove drop
        </Button>
      </div>
    </>
  );
}

function PartActions({ p, c, focus }: { p: EffectivePart; c: EditCtx; focus: NameFocus }) {
  return (
    <>
      <NameField key={`part:${p.start}`} name={p.name} placeholder={kindWord(p.kind)} focus={focus} onEscape={toStripItem} onSave={(v) => c.onEdit(edits.renamePart(p, v))} />
      {/* what kind of section it is: tiles in view, one click, in the order the kinds come in a song */}
      <Section title="Type" value={kindWord(p.kind)}>
        <ChoiceTiles<PartKind> label="Section type" columns={3} value={p.kind} options={KINDS.map((k) => ({ value: k, label: kindWord(k) }))} onChange={(k) => k !== p.kind && c.onEdit(edits.setPartKind(p, k))} />
      </Section>
      <MoveBeat label="Move beat 1 in this section" range={[p.start, p.end]} c={c} />
      {p.kind === "mix" && (
        <Button
          onClick={() => {
            const e = edits.splitSong(c.data, p.end);
            if (e) c.onEdit(e);
          }}
        >
          Split song at the end of this mix
        </Button>
      )}
    </>
  );
}

/** The edit controls of the selected item (TimelineSide's renderActions). */
export function ItemActions(p: { item: Resolved; c: EditCtx; focus: NameFocus }) {
  return p.item.kind === "unsure" ? null : <div className="group">{itemActions(p)}</div>;
}

function itemActions({ item, c, focus }: { item: Resolved; c: EditCtx; focus: NameFocus }): ReactNode {
  if (c.readOnly)
    return (
      <>
        <p className="t-label">{c.blockedText}</p>
        {/* saving a clip does not edit the map: it stays (disabled while the engine is away) */}
        {c.clip && item.kind === "drop" && <ClipAction spec={dropSpec(item.drop)} ui={c.clip} />}
        {c.clip && item.kind === "range" && <ClipAction spec={rangeSpec(item.start, item.end)} ui={c.clip} />}
      </>
    );
  const a = c.data;
  switch (item.kind) {
    case "drop":
      return <DropActions d={item.drop} item={item} c={c} />;
    case "possible":
      return (
        <Button variant={c.quiet ? "secondary" : "primary"} onClick={() => c.onEdit(edits.promote(a, item.drop))}>
          Make it a drop
        </Button>
      );
    case "song": {
      const i = item.index;
      const last = i === a.songs.length - 1;
      const inSong = c.playheadSong === i;
      return (
        <>
          <NameField key={`song:${item.song.start}`} name={item.song.name} placeholder={songName({ ...item.song, name: null }, i)} focus={focus} onEscape={toStripItem} onSave={(v) => c.onEdit(edits.renameSong(a, i, v))} />
          <div className="btn-row">
            <Button
              disabled={!inSong}
              onClick={() => {
                const e = edits.splitSong(a, c.now());
                if (e) c.onEdit(e);
              }}
            >
              Split here
            </Button>
            {!last && (
              <Button onClick={() => c.onEdit(edits.merge(a.songs[i + 1].start))}>
                Merge with next
              </Button>
            )}
            {last && i > 0 && (
              <Button onClick={() => c.onEdit(edits.merge(item.song.start))}>
                Merge with previous
              </Button>
            )}
            {!inSong && <p className="t-caption disabled-reason">{SPLIT_BLOCKED}</p>}
          </div>
        </>
      );
    }
    case "boundary":
      return (
        <>
          <Nudges item={item} c={c} />
          <Button onClick={() => c.onEdit(edits.merge(item.t))}>
            Merge songs
          </Button>
        </>
      );
    case "part":
      return <PartActions p={item.part} c={c} focus={focus} />;
    case "range":
      return (
        <>
          <MoveBeat label="Move beat 1 in these sections" range={[item.start, item.end]} c={c} />
          {contestedIn(a, item.start, item.end) && (
            <Button onClick={() => c.onEdit(edits.confirmBars(item.start, item.end))}>
              Bar lines are right
            </Button>
          )}
          {c.clip && <ClipAction spec={rangeSpec(item.start, item.end)} ui={c.clip} />}
        </>
      );
    case "contested":
      return (
        <>
          <MoveBeat label="Move beat 1 in this stretch" range={item.span} c={c} />
          <Button onClick={() => c.onEdit(edits.confirmBars(item.span[0], item.span[1]))}>
            Bar lines are right
          </Button>
        </>
      );
    case "unsure":
      return null;
  }
}

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop, EffectivePart } from "../api/types";
import { describeError } from "../lib/errors";
import { editCount, kindWord, needsCheck, songName, type Resolved, type Selection } from "../lib/songMap";
import { edits, stepDownbeat, boundaryDragTarget, type Edit } from "../lib/songMapEdit";
import type { SaveState } from "../lib/useSongMapEdits";
import type { ClipUi } from "../lib/useClipBank";
import { dropSpec, rangeSpec } from "../lib/clipBank";
import { ClipAction, clipMenuItem } from "./ClipAction";
import ConfirmDialog from "./ConfirmDialog";

export const NAME_MAX = 80;
const SPLIT_BLOCKED = "Move the playhead into this song to split it.";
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
  /** the song under the playhead (Split at playhead), or -1 */
  playheadSong: number;
  /** the clip bank, once the screen has one: Add as clip in the drop, range and menu */
  clip?: ClipUi;
  /** the playhead now */
  now: () => number;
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
  /** the menu stays open (a submenu step) */
  keep?: boolean;
  /** why the item is disabled, as text under it */
  hint?: string;
}

// ---- head line 3 --------------------------------------------------------------------------------------

/** "Saving…" / "Saved" / "Not saved. Retry" (empty until the first edit). `sep`: a " · " before it. */
export function SaveNote({ save, onRetry, sep }: { save: SaveState; onRetry: () => void; sep: boolean }) {
  if (save.kind === "idle") return null;
  const dot = sep ? " · " : "";
  if (save.kind === "saving") return <span className="save-state">{`${dot}Saving…`}</span>;
  if (save.kind === "saved") return <span className="save-state">{`${dot}Saved`}</span>;
  if (save.kind === "rejected")
    return (
      <span className="save-state" title={save.text}>
        {`${dot}${save.text}`}
      </span>
    );
  return (
    <span className="save-state danger-text">
      {`${dot}Not saved.`}{" "}
      <button type="button" className="btn ghost inline-btn danger-text" onClick={onRetry}>
        Retry
      </button>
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
    case "song":
      if (at !== undefined)
        return [{ label: "Split song here", edit: true, run: () => { const e = edits.splitSong(a, at); if (e) c.onEdit(e); } }];
      return [
        { label: "Rename", edit: true, run: () => c.onRename({ kind: "song", t: item.song.start }) },
        {
          label: "Split at playhead",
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
      ];
    case "boundary":
      return [{ label: "Merge songs", edit: true, run: () => c.onEdit(edits.merge(item.t)) }];
    case "part":
      return [{ label: "Rename", edit: true, run: () => c.onRename({ kind: "part", t: item.part.start }) }, ...shift([item.part.start, item.part.end])];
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

function MenuButtons({ items, readOnly, reason, onDone }: { items: MenuItem[]; readOnly: boolean; reason: string; onDone: () => void }) {
  const hintId = useId();
  return (
    <>
      {items.map((m, i) => (
        <Fragment key={m.id ?? m.label}>
          <button
            type="button"
            role="menuitem"
            className={`btn ghost${m.danger ? " danger-text" : ""}`}
            autoFocus={i === 0}
            disabled={m.disabled || (m.edit && readOnly)}
            aria-describedby={m.hint && m.disabled ? `${hintId}-${i}` : undefined}
            onClick={() => {
              if (!m.keep) onDone();
              m.run();
            }}
          >
            {m.icon}
            {m.icon && " "}
            {m.label}
          </button>
          {m.hint && m.disabled && (
            <span role="none" id={`${hintId}-${i}`} className="menu-note">
              {m.hint}
            </span>
          )}
        </Fragment>
      ))}
      {readOnly && items.some((m) => m.edit) && (
        <span role="none" className="menu-note">
          {reason}
        </span>
      )}
    </>
  );
}

/** Right-click menu on the strip, at the pointer. `Esc` or a click elsewhere closes it. */
export function ContextMenu({ x, y, items, readOnly, reason, onClose, label = "Song map item" }: { x: number; y: number; items: MenuItem[]; readOnly: boolean; reason: string; onClose: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  // kept inside the viewport near the right and bottom edges
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: Math.max(0, Math.min(x, window.innerWidth - r.width)), y: Math.max(0, Math.min(y, window.innerHeight - r.height)) });
  }, [x, y]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      // ↑ ↓ Home End move through the enabled items (and never reach the timeline)
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const list = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
      if (!list.length) return;
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const n = list.length;
      const next = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : e.key === "ArrowDown" ? (i + 1) % n : (i - 1 + n) % n;
      list[next].focus();
    };
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="menu context-menu" role="menu" aria-label={label} style={{ left: `${pos.x}px`, top: `${pos.y}px` }}>
      <MenuButtons items={items} readOnly={readOnly} reason={reason} onDone={onClose} />
    </div>
  );
}

/** The ⋯ menu in the panel header: the selected item's verbs. */
export function PanelMenu({ items, readOnly, reason, label = "Item actions" }: { items: MenuItem[]; readOnly: boolean; reason: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setOpen(false);
        btn.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div className="menu-wrap" ref={wrap}>
      <button ref={btn} type="button" className="btn ghost icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        ⋯
      </button>
      {open && (
        <div className="menu" role="menu">
          <MenuButtons items={items} readOnly={readOnly} reason={reason} onDone={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

/** Head ⋯ menu items: Undo / Redo (each naming its step), Reset edits…, Free stem cache. */
export function HeadMenuItems(p: {
  close: () => void;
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
}) {
  const [stemsNote, setStemsNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const free = async () => {
    setBusy(true);
    try {
      setStemsNote(await p.onFreeStems());
    } catch (e) {
      setStemsNote(describeError(e, "Couldn't free the stem cache."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" role="menuitem" className="btn ghost" disabled={!p.undoLabel || p.readOnly} onClick={() => { p.close(); p.onUndo(); }}>
        {p.undoLabel ? `Undo ${p.undoLabel}` : "Undo"}
      </button>
      <button type="button" role="menuitem" className="btn ghost" disabled={!p.redoLabel || p.readOnly} onClick={() => { p.close(); p.onRedo(); }}>
        {p.redoLabel ? `Redo ${p.redoLabel}` : "Redo"}
      </button>
      <button type="button" role="menuitem" className="btn ghost danger-text" disabled={!p.canReset || p.readOnly} onClick={() => { p.close(); p.onReset(); }}>
        Reset edits…
      </button>
      <button type="button" role="menuitem" className="btn ghost" disabled={busy || !!p.stemsBlocked} onClick={() => void free()}>
        Free stem cache
      </button>
      {(stemsNote ?? p.stemsBlocked) && (
        <span role="none" className="menu-note">
          {stemsNote ?? p.stemsBlocked}
        </span>
      )}
    </>
  );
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
      {`Your ${n} edits (drops, songs, names and bar shifts) are removed and the map goes back to the analysis. You can undo this.`}
    </ConfirmDialog>
  );
}

// ---- side panel ---------------------------------------------------------------------------------------

/** A request to focus the Name field (R, double-click, Rename): `token` bumps; `consumed` is the last one served. */
export interface NameFocus {
  token: number;
  consumed: MutableRefObject<number>;
}

/** Name `.input`: ↵ or blur saves, `Esc` reverts and returns focus to the strip item, empty restores the default. */
function NameField({ name, placeholder, focus, onSave }: { name: string | null; placeholder: string; focus: NameFocus; onSave: (v: string) => void }) {
  const [value, setValue] = useState(name ?? "");
  const input = useRef<HTMLInputElement>(null);
  const skipBlur = useRef(false);
  // keyed per item by the caller: typed text belongs to this item. It is saved here on blur, ↵, or
  // when the field goes away (another item selected, a drop clicked), never to the next item.
  const latest = useRef({ value, name, onSave });
  latest.current = { value, name, onSave };
  const saved = useRef(name ?? "");
  useEffect(() => {
    saved.current = name ?? "";
    setValue(name ?? "");
  }, [name]);
  useEffect(
    () => () => {
      const l = latest.current;
      if (l.value.trim() !== saved.current) l.onSave(l.value);
    },
    [],
  );
  useLayoutEffect(() => {
    // on mount too: a double-click selects the song and asks for its field in one go
    if (focus.token > focus.consumed.current) {
      focus.consumed.current = focus.token;
      input.current?.focus();
      input.current?.select();
    }
  }, [focus]);
  const commit = () => {
    if (value.trim() === saved.current) return;
    saved.current = value.trim();
    onSave(value);
  };
  return (
    <label className="stack-tight name-field">
      <span className="muted">Name</span>
      <input
        ref={input}
        className="input"
        value={value}
        placeholder={placeholder}
        maxLength={NAME_MAX}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => {
          if (skipBlur.current) skipBlur.current = false;
          else commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            skipBlur.current = true;
            commit();
            input.current?.blur();
          } else if (e.key === "Escape") {
            e.preventDefault();
            setValue(name ?? "");
            latest.current.value = name ?? ""; // reverted: nothing to save when the field goes away
            skipBlur.current = true;
            input.current?.blur();
            document.querySelector<HTMLElement>('.song-map [aria-current="true"]')?.focus();
          }
        }}
      />
    </label>
  );
}

function MoveBeat({ label, range, c }: { label: string; range: [number, number]; c: EditCtx }) {
  return (
    <div className="stack-tight">
      <h3 className="side-sub">{label}</h3>
      <div className="row actions">
        <button type="button" className="btn" onClick={() => c.onEdit(edits.shiftBars(range[0], range[1], -1))}>
          One beat earlier
        </button>
        <button type="button" className="btn" onClick={() => c.onEdit(edits.shiftBars(range[0], range[1], 1))}>
          One beat later
        </button>
      </div>
      <p className="muted hint">{MOVE_HELP}</p>
    </div>
  );
}

function Nudges({ item, c }: { item: Resolved; c: EditCtx }) {
  return (
    <div className="row nudge">
      <button type="button" className="btn" aria-label="Move one bar earlier" onClick={() => nudge(c, item, -1)}>
        ◂ 1 bar
      </button>
      <button type="button" className="btn" aria-label="Move one bar later" onClick={() => nudge(c, item, 1)}>
        1 bar ▸
      </button>
    </div>
  );
}

const canConfirmDrop = (d: EffectiveDrop) => needsCheck(d) && !d.off_downbeat && !d.confirmed;

function DropActions({ d, item, c }: { d: EffectiveDrop; item: Resolved; c: EditCtx }) {
  return (
    <>
      <Nudges item={item} c={c} />
      {c.clip && <ClipAction spec={dropSpec(d)} ui={c.clip} />}
      <div className="row actions">
        {canConfirmDrop(d) && (
          <button type="button" className="btn" onClick={() => c.onEdit(edits.confirmDrop(c.data, d))}>
            Drop time is right
          </button>
        )}
        <button type="button" className="btn" onClick={() => c.onEdit(edits.removeDrop(c.data, d))}>
          Remove drop
        </button>
      </div>
    </>
  );
}

function PartActions({ p, c, focus }: { p: EffectivePart; c: EditCtx; focus: NameFocus }) {
  return (
    <>
      <NameField key={`part:${p.start}`} name={p.name} placeholder={kindWord(p.kind)} focus={focus} onSave={(v) => c.onEdit(edits.renamePart(p, v))} />
      <MoveBeat label="Move beat 1 in this part" range={[p.start, p.end]} c={c} />
      {p.kind === "mix" && (
        <button
          type="button"
          className="btn"
          onClick={() => {
            const e = edits.splitSong(c.data, p.end);
            if (e) c.onEdit(e);
          }}
        >
          Split song at the end of this mix
        </button>
      )}
    </>
  );
}

/** The edit controls of the selected item (TimelineSide's renderActions). */
export function ItemActions({ item, c, focus }: { item: Resolved; c: EditCtx; focus: NameFocus }): ReactNode {
  if (c.readOnly)
    return (
      <>
        <p className="muted">{c.blockedText}</p>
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
        <button type="button" className="btn primary" onClick={() => c.onEdit(edits.promote(a, item.drop))}>
          Make it a drop
        </button>
      );
    case "song": {
      const i = item.index;
      const last = i === a.songs.length - 1;
      const inSong = c.playheadSong === i;
      return (
        <>
          <NameField key={`song:${item.song.start}`} name={item.song.name} placeholder={songName({ ...item.song, name: null }, i)} focus={focus} onSave={(v) => c.onEdit(edits.renameSong(a, i, v))} />
          <div className="stack-tight">
            <button
              type="button"
              className="btn"
              disabled={!inSong}
              onClick={() => {
                const e = edits.splitSong(a, c.now());
                if (e) c.onEdit(e);
              }}
            >
              Split at playhead
            </button>
            {!inSong && <p className="muted disabled-reason">{SPLIT_BLOCKED}</p>}
          </div>
          {!last && (
            <button type="button" className="btn" onClick={() => c.onEdit(edits.merge(a.songs[i + 1].start))}>
              Merge with next
            </button>
          )}
          {last && i > 0 && (
            <button type="button" className="btn" onClick={() => c.onEdit(edits.merge(item.song.start))}>
              Merge with previous
            </button>
          )}
        </>
      );
    }
    case "boundary":
      return (
        <>
          <Nudges item={item} c={c} />
          <button type="button" className="btn" onClick={() => c.onEdit(edits.merge(item.t))}>
            Merge songs
          </button>
        </>
      );
    case "part":
      return <PartActions p={item.part} c={c} focus={focus} />;
    case "range":
      return (
        <>
          <MoveBeat label="Move beat 1 in these parts" range={[item.start, item.end]} c={c} />
          {contestedIn(a, item.start, item.end) && (
            <button type="button" className="btn" onClick={() => c.onEdit(edits.confirmBars(item.start, item.end))}>
              Bar lines are right
            </button>
          )}
          {c.clip && <ClipAction spec={rangeSpec(item.start, item.end)} ui={c.clip} />}
        </>
      );
    case "contested":
      return (
        <>
          <MoveBeat label="Move beat 1 in this stretch" range={item.span} c={c} />
          <button type="button" className="btn" onClick={() => c.onEdit(edits.confirmBars(item.span[0], item.span[1]))}>
            Bar lines are right
          </button>
        </>
      );
    case "unsure":
      return null;
  }
}

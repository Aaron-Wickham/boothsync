import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLayer } from "./layers";

export type MenuItem = {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Muted line under the item, e.g. why it is disabled ("Unlock it to re-roll."). */
  hint?: string;
  danger?: boolean;
  /** Replaces the list in place, with a Back item first. */
  submenu?: MenuItem[];
  checked?: boolean;
  /** Muted text after the label, part of its name (e.g. "· no footage for part of it"). */
  detail?: string;
  /** Shown before the label (e.g. a camera chip); not part of the type-ahead text. */
  icon?: ReactNode;
  /** The menu stays open after it runs (e.g. a result shown in its hint). */
  keep?: boolean;
  /** A thin line above the item, starting a new group. */
  divider?: boolean;
};

const ITEM = '[role="menuitem"]:not(:disabled)';

/** Keyboard for an open menu: ↑ ↓ Home End and type-ahead between enabled items, Enter/Space activate. */
function useMenuKeys(ref: RefObject<HTMLElement | null>, open: boolean, onTab: () => void) {
  const tab = useRef(onTab);
  tab.current = onTab;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const root = ref.current;
      if (!root || e.key === "Escape") return; // Esc: the layer stack
      if (e.key === "Tab") return tab.current();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const list = [...root.querySelectorAll<HTMLButtonElement>(ITEM)];
      const i = list.indexOf(document.activeElement as HTMLButtonElement);
      const n = list.length;
      let next = -1;
      if (e.key === "ArrowDown") next = (i + 1) % n;
      else if (e.key === "ArrowUp") next = i < 0 ? n - 1 : (i - 1 + n) % n;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = n - 1;
      else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (i >= 0) list[i].click();
        return;
      } else if (e.key.length === 1 && /\S/.test(e.key)) {
        const ch = e.key.toLowerCase();
        for (let k = 1; k <= n; k++) {
          const j = (i + k + n) % n;
          if (labelOf(list[j]).startsWith(ch)) {
            next = j;
            break;
          }
        }
      } else return;
      // the key is the menu's: it never reaches the screen's shortcuts
      e.preventDefault();
      e.stopImmediatePropagation();
      if (n && next >= 0) list[next].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [ref, open]);
}

const labelOf = (el: HTMLElement) => (el.dataset.label ?? el.textContent ?? "").trim().toLowerCase();

/** Closes on a mousedown outside every element in `inside`. */
function useOutsideDown(open: boolean, inside: Array<RefObject<HTMLElement | null>>, onOutside: () => void) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  const refs = useRef(inside);
  refs.current = inside;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!refs.current.some((r) => r.current?.contains(e.target as Node))) cb.current();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);
}

/** The items, with a submenu swapping the list in place. Focus goes to the first enabled item (a top-level list: its checked item first). */
function MenuList({ items, onDone, rootRef }: { items: MenuItem[]; onDone: () => void; rootRef: RefObject<HTMLElement | null> }) {
  // by index: callers may rebuild the items on every render
  const [subAt, setSubAt] = useState<number | null>(null);
  const sub = subAt !== null ? (items[subAt] ?? null) : null;
  const hintId = useId();
  // after Back: focus returns to the submenu item that opened it
  const [returnTo, setReturnTo] = useState<number | null>(null);
  const list = sub?.submenu ?? items;
  // a passive effect: the menu's own ref is attached by then
  useEffect(() => {
    const root = rootRef.current;
    const back = returnTo !== null ? root?.querySelector<HTMLElement>(`[data-index="${returnTo}"]`) : null;
    // a top-level list starts on its checked item (in a submenu, Back comes first)
    const checked = subAt === null ? root?.querySelector<HTMLElement>(`${ITEM}[aria-current="true"]`) : null;
    (back ?? checked ?? root?.querySelector<HTMLElement>(ITEM))?.focus();
  }, [subAt, returnTo, rootRef]);
  const rows: ReactNode[] = list.map((m, i) => {
    const hid = m.hint ? `${hintId}-${i}` : undefined;
    return (
      <Fragment key={`${m.label}-${i}`}>
        {m.divider && i > 0 && <div role="separator" className="menu-sep" />}
        <button
          type="button"
          role="menuitem"
          className={`btn ghost menu-item${m.danger ? " danger-text" : ""}`}
          data-label={m.label}
          data-index={sub ? undefined : i}
          disabled={m.disabled}
          aria-haspopup={m.submenu ? "menu" : undefined}
          aria-current={m.checked ? "true" : undefined}
          aria-describedby={hid}
          onClick={() => {
            if (m.submenu) {
              setReturnTo(null);
              return setSubAt(i);
            }
            if (!m.keep) onDone();
            m.onSelect?.();
          }}
        >
          <span className="menu-check" aria-hidden="true">
            {m.checked ? "✓" : ""}
          </span>
          <span className="menu-label">
            {m.icon}
            {m.icon && " "}
            {m.label}
            {m.detail && (
              <>
                {" "}
                <span className="muted">{m.detail}</span>
              </>
            )}
          </span>
        </button>
        {m.hint && (
          <span role="none" id={hid} className="menu-note">
            {m.hint}
          </span>
        )}
      </Fragment>
    );
  });
  return (
    <>
      {sub && (
        <button type="button" role="menuitem" className="btn ghost menu-item menu-back" data-label="Back" onClick={() => {
            setReturnTo(subAt);
            setSubAt(null);
          }}>
          <span className="menu-check" aria-hidden="true">
            ◂
          </span>
          <span className="menu-label">Back</span>
        </button>
      )}
      {rows}
    </>
  );
}

/** A muted line after the items, e.g. why the edit items are disabled. */
const Note = ({ text }: { text?: string }) =>
  text ? (
    <span role="none" className="menu-note">
      {text}
    </span>
  ) : null;

interface MenuButtonProps {
  /** The menu's name, and the trigger's when it has no text of its own. */
  label: string;
  items: MenuItem[];
  /** Icon or content for the trigger; without it the trigger reads `label`. */
  trigger?: ReactNode;
  align?: "start" | "end";
  /** The trigger's accessible name when it differs from the menu's (e.g. "Camera, Cam 2"). */
  triggerLabel?: string;
  /** Replaces the trigger's classes. */
  triggerClass?: string;
  /** The trigger's tooltip when it differs from its name (e.g. "Help (?)"). */
  triggerTitle?: string;
  /** An extra class on the wrapper. */
  className?: string;
  disabled?: boolean;
  /** aria-describedby for the trigger (e.g. why it is disabled). */
  describedBy?: string;
  /** A muted line after the items. */
  note?: string;
  /** Called each time the menu opens. */
  onOpen?: () => void;
}

/** A trigger (text or icon) that opens a menu under it. Esc, an outside click or a choice closes it; focus returns to the trigger. */
export function MenuButton({ label, items, trigger, align = "end", triggerLabel, triggerClass, triggerTitle, className, disabled, describedBy, note, onOpen }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = (focus = true) => {
    setOpen(false);
    if (focus) btn.current?.focus();
  };
  useLayer(open, close);
  useMenuKeys(menu, open, () => close(false));
  useOutsideDown(open, [wrap], () => close(false));
  return (
    <div className={`menu-wrap${className ? ` ${className}` : ""}`} ref={wrap}>
      <button
        ref={btn}
        type="button"
        className={triggerClass ?? (trigger ? "btn ghost icon-btn" : "btn")}
        aria-label={triggerLabel ?? (trigger ? label : undefined)}
        title={triggerTitle ?? (trigger ? (triggerLabel ?? label) : undefined)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger ?? label}
      </button>
      {open && (
        <div ref={menu} className={`menu${align === "start" ? " menu-start" : ""}`} role="menu" aria-label={label} onPointerDown={(e) => e.stopPropagation()}>
          <MenuList items={items} rootRef={menu} onDone={close} />
          <Note text={note} />
        </div>
      )}
    </div>
  );
}

/** A menu at the pointer (right-click), kept inside the viewport. Esc or a click elsewhere calls `onClose`. */
export function ContextMenu({ x, y, items, label, onClose, note }: { x: number; y: number; items: MenuItem[]; label: string; onClose: () => void; note?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [before] = useState(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null));
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({ x: Math.max(0, Math.min(x, window.innerWidth - r.width)), y: Math.max(0, Math.min(y, window.innerHeight - r.height)) });
  }, [x, y]);
  const done = () => {
    onClose();
    before?.focus();
  };
  useLayer(true, done);
  useMenuKeys(ref, true, onClose);
  useOutsideDown(true, [ref], onClose);
  return (
    // a press inside the menu is the menu's: it must not reach a row under it (a timeline row starts a drag or a
    // selection on pointerdown, which would swallow the item's click)
    <div ref={ref} className="menu context-menu" role="menu" aria-label={label} style={{ left: `${pos.x}px`, top: `${pos.y}px` }} onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <MenuList items={items} rootRef={ref} onDone={done} />
      <Note text={note} />
    </div>
  );
}

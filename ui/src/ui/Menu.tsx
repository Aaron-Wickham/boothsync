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

/** The items, with a submenu swapping the list in place. Focus goes to the first enabled item of each list. */
function MenuList({ items, onDone, rootRef }: { items: MenuItem[]; onDone: () => void; rootRef: RefObject<HTMLElement | null> }) {
  const [sub, setSub] = useState<MenuItem | null>(null);
  const hintId = useId();
  // after Back: focus returns to the submenu item that opened it
  const [returnTo, setReturnTo] = useState<number | null>(null);
  const list = sub?.submenu ?? items;
  // a passive effect: the menu's own ref is attached by then
  useEffect(() => {
    const root = rootRef.current;
    const back = returnTo !== null ? root?.querySelector<HTMLElement>(`[data-index="${returnTo}"]`) : null;
    (back ?? root?.querySelector<HTMLElement>(ITEM))?.focus();
  }, [sub, returnTo, rootRef]);
  const rows: ReactNode[] = list.map((m, i) => {
    const hid = m.hint ? `${hintId}-${i}` : undefined;
    return (
      <Fragment key={`${m.label}-${i}`}>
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
              return setSub(m);
            }
            onDone();
            m.onSelect?.();
          }}
        >
          <span className="menu-check" aria-hidden="true">
            {m.checked ? "✓" : ""}
          </span>
          <span className="menu-label">{m.label}</span>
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
            setReturnTo(items.indexOf(sub));
            setSub(null);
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

/** A trigger (text or icon) that opens a menu under it. Esc, an outside click or a choice closes it; focus returns to the trigger. */
export function MenuButton({ label, items, trigger, align = "end" }: { label: string; items: MenuItem[]; trigger?: ReactNode; align?: "start" | "end" }) {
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
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className={trigger ? "btn ghost icon-btn" : "btn"}
        aria-label={trigger ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {trigger ?? label}
      </button>
      {open && (
        <div ref={menu} className={`menu${align === "start" ? " menu-start" : ""}`} role="menu" aria-label={label}>
          <MenuList items={items} rootRef={menu} onDone={close} />
        </div>
      )}
    </div>
  );
}

/** A menu at the pointer (right-click), kept inside the viewport. Esc or a click elsewhere calls `onClose`. */
export function ContextMenu({ x, y, items, label, onClose }: { x: number; y: number; items: MenuItem[]; label: string; onClose: () => void }) {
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
    <div ref={ref} className="menu context-menu" role="menu" aria-label={label} style={{ left: `${pos.x}px`, top: `${pos.y}px` }}>
      <MenuList items={items} rootRef={ref} onDone={done} />
    </div>
  );
}

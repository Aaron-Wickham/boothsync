import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useLayer } from "./layers";
import { Icon, type IconName } from "./Icon";
import { menuIcon } from "./menuIcon";

export type MenuItem = {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** Muted line under the item, e.g. why it is disabled ("Unlock it to re-cut."). */
  hint?: string;
  danger?: boolean;
  /** Replaces the list in place, with a Back item first. */
  submenu?: MenuItem[];
  /** One of a set, and whether it is the one that is on. Leave it out for an action. */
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

const ITEM = '[role^="menuitem"]:not(:disabled)';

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
    const checked = subAt === null ? root?.querySelector<HTMLElement>(`${ITEM}[aria-checked="true"]`) : null;
    (back ?? checked ?? root?.querySelector<HTMLElement>(ITEM))?.focus();
  }, [subAt, returnTo, rootRef]);
  const iconOf = (m: MenuItem) => (m.icon || m.checked !== undefined ? null : menuIcon(m.label));
  /** one item with an icon gives every name the same start */
  const icons = list.some((m) => iconOf(m) !== null);
  const rows: ReactNode[] = list.map((m, i) => {
    const hid = m.hint ? `${hintId}-${i}` : undefined;
    const auto = iconOf(m);
    const slot = icons && !auto && !m.icon && m.checked === undefined;
    return (
      <Fragment key={`${m.label}-${i}`}>
        {m.divider && i > 0 && <div role="separator" className="menu-sep" />}
        <button
          type="button"
          role={m.checked === undefined ? "menuitem" : "menuitemradio"}
          className={`btn ghost menu-item${m.danger ? " danger-text" : ""}`}
          data-label={m.label}
          data-index={sub ? undefined : i}
          disabled={m.disabled}
          aria-haspopup={m.submenu ? "menu" : undefined}
          aria-checked={m.checked}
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
            {m.checked && <Icon name="check" />}
          </span>
          <span className="menu-label">
            {m.icon ?? (auto ? <Icon name={auto} /> : slot ? <span className="menu-slot" aria-hidden="true" /> : null)}
            {m.icon && " "}
            {m.label}
            {m.detail && (
              <>
                {" "}
                <span className="muted">{m.detail}</span>
              </>
            )}
          </span>
          {/* older labels still type their own arrow */}
          {m.submenu && <Icon name="chevronRight" className="menu-go" />}
        </button>
        {m.hint && (
          <span role="none" id={hid} className={icons && !m.icon && m.checked === undefined ? "menu-note under-name" : "menu-note"}>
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
            <Icon name="chevronLeft" />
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
  /** Icon or content for the trigger; without it the trigger reads `label`. "⋯" draws the More icon button, whatever `triggerClass` says. */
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
  /** With one item the menu is a plain button instead; this draws it as an icon button (named by the item) where a row has no room for words. */
  singleIcon?: IconName;
  /** The icon button's own name, when the item's words alone would repeat on every row ("Remove GX010044…"). */
  singleLabel?: string;
  /**
   * The trigger runs this instead of opening a menu: for a trigger that stays the same control while what it
   * offers comes and goes (Help: a menu on a screen with a tour, straight to the shortcut sheet without one).
   */
  direct?: () => void;
}

const EDGE = 8; // px kept clear between a menu and the window's edge

/**
 * Where an open menu sits, in the window: under its trigger, lined up on the side `align` asks for, but
 * moved or flipped so all of it is on screen (a trigger near the left edge opens rightward, one near the
 * bottom opens upward). Fixed to the window, so a panel or lane that clips its overflow can't cut it off.
 */
export function placeMenu(trigger: DOMRect, menu: { width: number; height: number }, view: { width: number; height: number }, align: "start" | "end", gap = 4) {
  let left = align === "end" ? trigger.right - menu.width : trigger.left;
  if (left + menu.width > view.width - EDGE) left = view.width - EDGE - menu.width;
  if (left < EDGE) left = EDGE;
  const below = trigger.bottom + gap;
  const above = trigger.top - gap - menu.height;
  const top = below + menu.height <= view.height - EDGE || above < EDGE ? Math.min(below, Math.max(EDGE, view.height - EDGE - menu.height)) : above;
  return { left: Math.round(left), top: Math.round(top) };
}

/** A trigger (text or icon) that opens a menu under it. Esc, an outside click or a choice closes it; focus returns to the trigger. */
export function MenuButton(props: MenuButtonProps) {
  // a menu of one is never a menu: its one action is a plain button (DESIGN §9, Calm screens)
  const only = props.items.length === 1 && !props.items[0].submenu ? props.items[0] : null;
  return only && !props.direct ? <SingleAction {...props} item={only} /> : <MenuTrigger {...props} />;
}

/** The one action of a one-item menu, as a quiet button; why it is off shows beside it, never only in a tooltip. */
function SingleAction({ item, className, disabled, describedBy, note, singleIcon, singleLabel }: MenuButtonProps & { item: MenuItem }) {
  const whyId = useId();
  const off = disabled || item.disabled;
  const why = (item.disabled ? item.hint : undefined) ?? (off ? note : undefined);
  return (
    <div className={`menu-wrap menu-single${className ? ` ${className}` : ""}`}>
      {why && (
        <span id={whyId} className="muted menu-single-why">
          {why}
        </span>
      )}
      <button
        type="button"
        className={`btn ghost ${singleIcon ? "icon-btn" : "sm"}${item.danger ? " danger-text" : ""}`}
        aria-label={singleIcon ? (singleLabel ?? item.label) : undefined}
        title={singleIcon ? item.label : (item.hint ?? undefined)}
        aria-describedby={[describedBy, why ? whyId : null].filter(Boolean).join(" ") || undefined}
        disabled={off}
        onClick={item.onSelect}
      >
        {singleIcon ? <Icon name={singleIcon} /> : item.label}
        {!singleIcon && item.detail ? <span className="muted">{` ${item.detail}`}</span> : null}
      </button>
    </div>
  );
}

function MenuTrigger({ label, items, trigger, align = "end", triggerLabel, triggerClass, triggerTitle, className, disabled, describedBy, note, onOpen, direct }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // a result under an item ("Freed 449 MB.") makes an open menu taller: it is placed again
  const notes = items.map((m) => m.hint ?? "").join("\n");
  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const place = () => {
      const t = btn.current?.getBoundingClientRect();
      const m = menu.current;
      if (!t || !m) return;
      setPos(placeMenu(t, { width: m.offsetWidth, height: m.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }, align));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, align, items.length, notes]);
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
        className={trigger === "more" ? `${triggerClass ?? "btn ghost"} icon-btn` : (triggerClass ?? (trigger ? "btn ghost icon-btn" : "btn"))}
        aria-label={triggerLabel ?? (trigger ? label : undefined)}
        title={triggerTitle ?? (trigger ? (triggerLabel ?? label) : undefined)}
        aria-haspopup={direct ? "dialog" : "menu"}
        aria-expanded={direct ? undefined : open}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={() => {
          if (direct) return direct();
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {trigger === "more" ? <Icon name="more" /> : (trigger ?? label)}
      </button>
      {open && !direct && (
        <div
          ref={menu}
          className={`menu menu-placed${align === "start" ? " menu-start" : ""}`}
          role="menu"
          aria-label={label}
          style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { opacity: 0 }} // not `visibility`: a hidden item can't take the focus that opening gives it
          onPointerDown={(e) => e.stopPropagation()}
        >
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
    <div ref={ref} className="menu context-menu" role="menu" tabIndex={-1} aria-label={label} style={{ left: `${pos.x}px`, top: `${pos.y}px` }} onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <MenuList items={items} rootRef={ref} onDone={done} />
      <Note text={note} />
    </div>
  );
}

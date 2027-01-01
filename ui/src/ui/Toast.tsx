import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconButton } from "./Button";
import { Icon } from "./Icon";

export type ToastOptions = { action?: { label: string; onClick: () => void }; ms?: number };
/** Shows a toast; the function it returns takes that toast away early (its Undo no longer fits what just happened). */
type ToastFn = (msg: string, opts?: ToastOptions) => () => void;
interface ToastItem extends ToastOptions {
  id: number;
  msg: string;
}

const ToastContext = createContext<ToastFn>(() => () => {});

/** Shows a short message in the bottom right corner; outside a ToastProvider it does nothing. */
export function useToast(): ToastFn {
  return useContext(ToastContext);
}

function ToastView({ t, onDone }: { t: ToastItem; onDone: () => void }) {
  const left = useRef(t.ms ?? 5000);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(onDone);
  done.current = onDone;
  const start = useCallback(() => {
    clearTimeout(timer.current);
    started.current = Date.now();
    timer.current = setTimeout(() => done.current(), left.current);
  }, []);
  // held while the pointer is over it or the keyboard is inside it (its Undo): either one keeps it up
  const held = useRef({ hover: false, focus: false });
  const hold = (why: "hover" | "focus", on: boolean) => {
    const was = held.current.hover || held.current.focus;
    held.current[why] = on;
    const now = held.current.hover || held.current.focus;
    if (now && !was) {
      clearTimeout(timer.current);
      left.current -= Date.now() - started.current;
    } else if (!now && was) start();
  };
  useEffect(() => {
    start();
    return () => clearTimeout(timer.current);
  }, [start]);
  return (
    <div
      className="toast"
      aria-atomic="true"
      onMouseEnter={() => hold("hover", true)}
      onMouseLeave={() => hold("hover", false)}
      onFocus={() => hold("focus", true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold("focus", false);
      }}
    >
      <span className="toast-msg">{t.msg}</span>
      {t.action && (
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => {
            t.action!.onClick();
            onDone();
          }}
        >
          {t.action.label}
        </button>
      )}
      <IconButton label="Dismiss" className="toast-close" onClick={onDone}>
        <Icon name="close" />
      </IconButton>
    </div>
  );
}

/** At most this many toasts at once: a newer one pushes the oldest plain one out. */
const MAX_TOASTS = 3;
/** One with a button (Undo) is only pushed out past this many. */
const MAX_WITH_ACTION = 5;

/** The toasts that stay when a new one is last in `ts`. */
function kept(ts: ToastItem[]): ToastItem[] {
  let out = ts;
  while (out.length > MAX_TOASTS) {
    const plain = out.findIndex((t, i) => !t.action && i < out.length - 1);
    if (plain < 0 && out.length <= MAX_WITH_ACTION) break;
    out = out.filter((_, i) => i !== Math.max(0, plain));
  }
  return out;
}

/** The side panels' button rows that sit in the bottom right corner: a toast stands just above them, never on them. */
export const CORNER_FEET = ".drops-foot, .export-foot, .clips-foot, .sync-foot, .settings-foot, .panel-foot, .continue-foot, .export-bar";
/** px: the gap under a toast (the corner's own margin, and above a footer). */
const GAP = 16;
/** px: a footer whose right edge is this close to the window's is in the toasts' corner. */
const CORNER = 48;

/** How far up from the window's bottom the toasts sit: above a footer in the bottom right corner, else the margin. */
export function toastLift(): number {
  let lift = GAP;
  for (const f of document.querySelectorAll<HTMLElement>(CORNER_FEET)) {
    const r = f.getBoundingClientRect();
    if (!r.width || !r.height || r.right < window.innerWidth - CORNER || r.bottom < window.innerHeight - 3 * CORNER) continue;
    lift = Math.max(lift, Math.round(window.innerHeight - r.top + GAP / 2));
  }
  return lift;
}

/** Wraps the app: `useToast()` below it posts to one polite live region in the bottom right corner. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const toast = useCallback<ToastFn>((msg, opts) => {
    const id = ++next.current;
    setToasts((ts) => kept([...ts, { id, msg, ...opts }]));
    return () => setToasts((ts) => (ts.some((t) => t.id === id) ? ts.filter((t) => t.id !== id) : ts));
  }, []);
  const remove = (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id));
  // above whatever button row is in the corner now (measured as a toast shows, as the window resizes, and as the screen changes)
  const [lift, setLift] = useState(GAP);
  const shown = toasts.length > 0;
  useLayoutEffect(() => {
    if (!shown) return;
    const measure = () => setLift(toastLift());
    measure();
    window.addEventListener("resize", measure);
    // another step's footer, or one that comes or goes while the toast is up
    const seen = new MutationObserver(measure);
    seen.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.removeEventListener("resize", measure);
      seen.disconnect();
    };
  }, [shown, toasts]);
  return (
    <ToastContext.Provider value={toast}>
      {children}
      {/* always present so additions are announced; no role, so screens' own role="status" regions stay unique */}
      <div className="toast-region" aria-live="polite" style={{ bottom: lift }}>
        {toasts.map((t) => (
          <ToastView key={t.id} t={t} onDone={() => remove(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

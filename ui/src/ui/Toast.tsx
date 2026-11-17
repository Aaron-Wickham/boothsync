import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

export type ToastOptions = { action?: { label: string; onClick: () => void }; ms?: number };
type ToastFn = (msg: string, opts?: ToastOptions) => void;
interface ToastItem extends ToastOptions {
  id: number;
  msg: string;
}

const ToastContext = createContext<ToastFn>(() => {});

/** Shows a short message at the bottom centre; outside a ToastProvider it does nothing. */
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
  const pause = () => {
    clearTimeout(timer.current);
    left.current -= Date.now() - started.current;
  };
  useEffect(() => {
    start();
    return () => clearTimeout(timer.current);
  }, [start]);
  return (
    <div className="toast" aria-atomic="true" onMouseEnter={pause} onMouseLeave={start}>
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
    </div>
  );
}

/** Wraps the app: `useToast()` below it posts to one polite live region at the bottom centre. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const toast = useCallback<ToastFn>((msg, opts) => {
    const id = ++next.current;
    setToasts((ts) => [...ts, { id, msg, ...opts }]);
  }, []);
  const remove = (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id));
  return (
    <ToastContext.Provider value={toast}>
      {children}
      {/* always present so additions are announced; no role, so screens' own role="status" regions stay unique */}
      <div className="toast-region" aria-live="polite">
        {toasts.map((t) => (
          <ToastView key={t.id} t={t} onDone={() => remove(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

import { createContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readStored, writeNow } from "../lib/storage";

export interface RowsState {
  open: string | null;
  /** Opens a row (and closes the one that was open), or closes it. `head` stays where it is on screen. */
  toggle: (id: string, head: HTMLElement) => void;
}

/** Set inside a `Rows`: every Section there is one of its summary rows. Null inside an open row, where a Section is a plain one. */
export const RowsContext = createContext<RowsState | null>(null);

interface RowsProps {
  /** The row that starts open: the panel's main decision. Left out, all start closed. */
  first?: string | null;
  /** Remembers the open row on this Mac (a `boothsync:` key), for a panel whose rows come and go with what is selected. */
  storageKey?: string;
  /** Controlled: pass both when the open row decides something outside it. */
  open?: string | null;
  onOpen?: (id: string | null) => void;
  className?: string;
  children: ReactNode;
}

/** Room for the opened row: its title stays under the pointer, then the panel scrolls until its content shows (never its title away). */
function keepInView(head: HTMLElement, top: number) {
  const box = head.closest<HTMLElement>(".panel-body");
  if (!box) return;
  box.scrollTop += head.getBoundingClientRect().top - top;
  const frame = box.getBoundingClientRect();
  const row = (head.closest("section") ?? head).getBoundingClientRect();
  const past = Math.min(row.bottom - frame.bottom, row.top - frame.top);
  if (past > 0) box.scrollTop += past;
}

/**
 * A panel's settings as summary rows: what each is set to at its right, its controls in place when it is opened, one
 * open at a time. Its children are Sections (each with a `value`); lines between them stand between the rows.
 */
export function Rows({ first = null, storageKey, open: openProp, onOpen, className, children }: RowsProps) {
  const [own, setOwn] = useState<string | null>(() => {
    const kept = storageKey ? readStored(storageKey) : null;
    return typeof kept === "string" ? kept || null : first;
  });
  const open = openProp === undefined ? own : openProp;
  const moved = useRef<{ head: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (moved.current) keepInView(moved.current.head, moved.current.top);
    moved.current = null;
  }, [open]);
  const latest = useRef(onOpen);
  latest.current = onOpen;
  const state = useMemo<RowsState>(
    () => ({
      open,
      toggle: (id, head) => {
        const next = open === id ? null : id;
        moved.current = { head, top: head.getBoundingClientRect().top };
        setOwn(next);
        latest.current?.(next);
        if (storageKey) writeNow(storageKey, next ?? "");
      },
    }),
    [open, storageKey],
  );
  return (
    <div className={className ? `ui-rows ${className}` : "ui-rows"}>
      <RowsContext.Provider value={state}>{children}</RowsContext.Provider>
    </div>
  );
}

/** Rows that belong together, under a heading of their own (a camera each, say). They stay rows of the panel: one open among all of them. */
export function RowGroup({ title, tip, children }: { title: string; tip?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="ui-row-group" aria-labelledby={id}>
      <h3 id={id} className="t-heading" title={tip}>
        {title}
      </h3>
      {children}
    </section>
  );
}

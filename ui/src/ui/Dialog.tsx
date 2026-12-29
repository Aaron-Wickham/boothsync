import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../lib/dialog";
import { useLayer } from "./layers";

export interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** The buttons row; it sits outside the scrolling body, so it stays visible. */
  actions?: ReactNode;
  describedBy?: string;
  /** false: neither Esc nor a scrim click closes it (e.g. while busy). */
  dismissible?: boolean;
  /** Room for a picker (a strip of the whole set), where the words of a plain question would run too long. */
  wide?: boolean;
  /** Element (or selector inside the dialog) to focus first; else the first focusable one. */
  initialFocus?: RefObject<HTMLElement | null> | string;
}

/** Modal dialog on the layer stack: focus trapped, Esc and a scrim mousedown close it when dismissible. Drawn on
 * <body> (a portal), so no panel's own stacking (a z-index, opacity, a transform) can put the layout's drag grips
 * or anything else over its scrim. */
export function Dialog({ title, onClose, children, actions, describedBy, dismissible = true, wide, initialFocus }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const can = useRef(dismissible);
  can.current = dismissible;
  const close = useRef(onClose);
  close.current = onClose;

  // before useDialogFocus: it leaves focus alone when something inside already has it
  const initial = useRef(initialFocus);
  useEffect(() => {
    const i = initial.current;
    const el = typeof i === "string" ? ref.current?.querySelector<HTMLElement>(i) : i?.current;
    el?.focus();
  }, []);
  useDialogFocus(ref);
  // a non-dismissible dialog still takes the Esc (it is modal), but stays open
  useLayer(true, () => can.current && close.current(), true);

  return createPortal(
    <div className="overlay" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && dismissible && onClose()}>
      <div ref={ref} className={wide ? "panel dialog wide" : "panel dialog"} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}>
        <h2 id={titleId}>{title}</h2>
        <div className="dialog-body">{children}</div>
        {actions && <div className="row dialog-actions">{actions}</div>}
      </div>
    </div>,
    document.body,
  );
}

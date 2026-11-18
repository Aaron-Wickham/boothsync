import { useId, useState, type ReactNode } from "react";

export function Panel({ title, actions, children, label }: { title?: string; actions?: ReactNode; children: ReactNode; label?: string }) {
  const name = label ?? title;
  return (
    <section className="panel" aria-label={name}>
      {(title || actions) && (
        <div className="panel-head">
          {title && <h2 className="grow side-title">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

interface DisclosureProps {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  /** Controlled: pass both to open it from outside (a shortcut that reveals a field). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export function Disclosure({ title, summary, defaultOpen = false, open: openProp, onOpenChange, children }: DisclosureProps) {
  const [own, setOwn] = useState(defaultOpen);
  const open = openProp ?? own;
  const id = useId();
  const toggle = () => {
    if (openProp === undefined) setOwn(!open);
    onOpenChange?.(!open);
  };
  return (
    <div className="disclosure">
      <button type="button" className="disclosure-btn" aria-expanded={open} aria-controls={id} onClick={toggle}>
        <span className="disclosure-title">{title}</span>
        {summary && <span className="disclosure-summary muted">{summary}</span>}
        <span className="disclosure-glyph" aria-hidden="true">
          {open ? "⌄" : "›"}
        </span>
      </button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

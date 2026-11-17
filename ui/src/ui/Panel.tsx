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

export function Disclosure({ title, summary, defaultOpen = false, children }: { title: string; summary?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="disclosure">
      <button type="button" className="disclosure-btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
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

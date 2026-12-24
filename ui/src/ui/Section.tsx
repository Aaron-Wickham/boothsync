import { useId, useState, type ReactNode } from "react";
import { readStored, writeNow } from "../lib/storage";
import { Icon } from "./Icon";

interface SectionProps {
  title: string;
  /** At the title's right: a quiet button, a count, a switch. */
  action?: ReactNode;
  /** The title folds the content away. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Remembers open or closed on this Mac (a `boothsync:` key). */
  storageKey?: string;
  children: ReactNode;
  className?: string;
}

/** A titled part of a panel or page: the title, 8px, its content. Sections stand 24px apart with no rule between. */
export function Section({ title, action, collapsible = false, defaultOpen = true, storageKey, children, className }: SectionProps) {
  const id = useId();
  const [own, setOwn] = useState(() => {
    const kept = collapsible && storageKey ? readStored(storageKey) : null;
    return typeof kept === "boolean" ? kept : defaultOpen;
  });
  const open = !collapsible || own;
  const toggle = () => {
    setOwn(!own);
    if (storageKey) writeNow(storageKey, !own);
  };
  return (
    <section className={className ? `ui-section ${className}` : "ui-section"} aria-labelledby={`${id}-title`}>
      <div className="ui-section-head">
        <h3 className="t-heading">
          {collapsible ? (
            <button type="button" className="ui-section-toggle" aria-expanded={open} aria-controls={`${id}-body`} onClick={toggle}>
              <span id={`${id}-title`}>{title}</span>
              <span className="disclosure-glyph">
                <Icon name="chevronRight" />
              </span>
            </button>
          ) : (
            <span id={`${id}-title`}>{title}</span>
          )}
        </h3>
        {action}
      </div>
      <div id={`${id}-body`} className="ui-section-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

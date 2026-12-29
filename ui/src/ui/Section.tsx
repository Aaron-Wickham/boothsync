import { useId, useState, type ReactNode, type Ref } from "react";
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
  /** Shown whatever the fold says, while something inside needs an answer. */
  hold?: boolean;
  /** The title's tooltip: more than a line of the panel should say. */
  tip?: string;
  /** The name a tour finds it by (`data-tour`). */
  tour?: string;
  /** The title takes focus when something moves you here. */
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
  className?: string;
}

/** A titled part of a panel or page: the title, 8px, its content. Sections stand 24px apart with no rule between. */
export function Section({ title, action, collapsible = false, defaultOpen = true, storageKey, hold = false, tip, tour, titleRef, children, className }: SectionProps) {
  const id = useId();
  const [own, setOwn] = useState(() => {
    const kept = collapsible && storageKey ? readStored(storageKey) : null;
    return typeof kept === "boolean" ? kept : defaultOpen;
  });
  const open = !collapsible || own || hold;
  const toggle = () => {
    if (hold) return; // held open: the fold stays as it was
    setOwn(!own);
    if (storageKey) writeNow(storageKey, !own);
  };
  return (
    <section className={className ? `ui-section ${className}` : "ui-section"} aria-labelledby={`${id}-title`} data-tour={tour}>
      <div className="ui-section-head">
        <h3 ref={titleRef} className="t-heading" title={tip} tabIndex={titleRef ? -1 : undefined}>
          {collapsible ? (
            <button type="button" className="ui-section-toggle" aria-expanded={open} aria-controls={`${id}-body`} aria-disabled={hold || undefined} onClick={toggle}>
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

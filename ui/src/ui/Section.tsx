import { useContext, useId, useState, type ReactNode, type Ref } from "react";
import { readStored, writeNow } from "../lib/storage";
import { Icon } from "./Icon";
import { RowsContext, type RowsState } from "./Rows";

interface SectionProps {
  title: string;
  /** As a summary row (inside `Rows`): what it is set to, in a few words at the row's right. */
  value?: ReactNode;
  /** As a summary row: its name among the rows, when two could have the same title (two cameras). The title when left out. */
  id?: string;
  /** As a summary row: before its title, a camera's number. */
  lead?: ReactNode;
  /** As a summary row: something in it was changed from its default, and the way back. Shown open and closed. */
  reset?: ReactNode;
  /** As a summary row: its content is made only while it is open. */
  lazy?: boolean;
  /** At the title's right: a quiet button, a count, a switch. On a summary row, while it is open. */
  action?: ReactNode;
  /** The title folds the content away. */
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Remembers open or closed on this Mac (a `boothsync:` key). */
  storageKey?: string;
  /** Shown whatever the fold says, while something inside needs an answer. */
  hold?: boolean;
  /** As a summary row: why it can't be opened now. It stays in its place, closed. */
  unavailable?: string | null;
  /** The title's tooltip: more than a line of the panel should say. */
  tip?: string;
  /** The name a tour finds it by (`data-tour`). */
  tour?: string;
  /** The title takes focus when something moves you here. */
  titleRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
  className?: string;
}

/**
 * A titled part of a panel or page: the title, 8px, its content. Sections stand 24px apart with no rule between.
 * Inside `Rows` it is one summary row: its title, its `value`, and its content in place while it is the open one.
 */
export function Section(props: SectionProps) {
  const rows = useContext(RowsContext);
  return rows ? <SummaryRow {...props} rows={rows} /> : <PlainSection {...props} />;
}

/** A row's value that needs a look. */
export const WarnValue = ({ children }: { children: ReactNode }) => (
  <span className="value-warn">
    <Icon name="warning" />
    {children}
  </span>
);

function SummaryRow({ title, value, id: named, lead, reset, lazy = false, action, hold = false, unavailable, tip, tour, titleRef, children, className, rows }: SectionProps & { rows: RowsState }) {
  const id = useId();
  const me = named ?? title;
  const open = !unavailable && (hold || rows.open === me);
  return (
    <section className={["ui-sum", className].filter(Boolean).join(" ")} data-open={open || undefined} aria-labelledby={`${id}-title`} data-tour={tour}>
      <div className="ui-sum-head">
        <h3 ref={titleRef} title={unavailable ?? tip} tabIndex={titleRef ? -1 : undefined}>
          <button
            type="button"
            className="ui-sum-hit"
            disabled={!!unavailable}
            aria-expanded={open}
            aria-controls={`${id}-body`}
            aria-labelledby={`${id}-title`}
            aria-describedby={value != null ? `${id}-value` : undefined}
            aria-disabled={hold || undefined}
            onClick={(e) => !hold && rows.toggle(me, e.currentTarget)}
          >
            {lead}
            <span id={`${id}-title`} className="ui-sum-title">
              {title}
            </span>
            {value != null && (
              <span id={`${id}-value`} className="ui-sum-value">
                {value}
              </span>
            )}
          </button>
        </h3>
        {open && action && <span className="ui-sum-action">{action}</span>}
        {reset && <span className="ui-sum-action">{reset}</span>}
        <span className="ui-sum-glyph">
          <Icon name="chevronRight" />
        </span>
      </div>
      <div id={`${id}-body`} className="ui-section-body" hidden={!open}>
        <RowsContext.Provider value={null}>{(open || !lazy) && children}</RowsContext.Provider>
      </div>
    </section>
  );
}

function PlainSection({ title, action, collapsible = false, defaultOpen = true, storageKey, hold = false, tip, tour, titleRef, children, className }: SectionProps) {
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

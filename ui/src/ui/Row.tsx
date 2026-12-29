import type { ReactNode } from "react";
import { Icon } from "./Icon";

interface RowBase {
  label: string;
  /** The trade's own word for it, muted under the plain one, so someone who knows it finds it. */
  term?: string;
  /** Before the label: a camera's number, a small picture. */
  lead?: ReactNode;
  /** The label takes the panel's one label column (--label-w), so controls under each other start on one line. */
  aligned?: boolean;
  /** Something here was changed from its default. */
  dot?: boolean;
  /** The value or control. In a row that opens something it is words only. */
  children?: ReactNode;
  className?: string;
}
interface PlainRow extends RowBase {
  /** The id of the input the label names. */
  htmlFor?: string;
  onClick?: undefined;
}
interface ButtonRow extends RowBase {
  /** The whole row is one button, with a chevron at the far right. */
  onClick: () => void;
  /** A control of its own on the row, before the chevron (Reset). */
  action?: ReactNode;
  disabled?: boolean;
  /** This row's page is the one showing. */
  current?: boolean;
}

/** One line of a panel: a label at the left, its value or control at the right. At least 32px tall. */
export function Row(props: PlainRow | ButtonRow) {
  const { lead, term, aligned, dot, children, className } = props;
  const label = term ? (
    <>
      {props.label} <span className="ui-term">{term}</span>
    </>
  ) : (
    props.label
  );
  const cls = ["ui-row", aligned && "aligned", props.onClick && "opens", className].filter(Boolean).join(" ");
  const changed = dot && (
    <span className="ui-row-dot">
      <span className="sr-only">Changed</span>
    </span>
  );
  const value = children != null && <span className="ui-row-value">{children}</span>;
  if (props.onClick) {
    const { onClick, action, disabled, current } = props;
    return (
      <div className={cls} data-current={current || undefined} data-disabled={disabled || undefined}>
        <button type="button" className="ui-row-hit" onClick={onClick} disabled={disabled} aria-current={current || undefined}>
          {lead}
          <span className="ui-row-label">{label}</span> {changed} {value}
        </button>
        {action && <span className="ui-row-action">{action}</span>}
        <span className="ui-row-go">
          <Icon name="chevronRight" />
        </span>
      </div>
    );
  }
  return (
    <div className={cls}>
      {lead}
      {props.htmlFor ? (
        <label className="ui-row-label t-label" htmlFor={props.htmlFor}>
          {label}
        </label>
      ) : (
        <span className="ui-row-label t-label">{label}</span>
      )}
      {changed}
      {value}
    </div>
  );
}

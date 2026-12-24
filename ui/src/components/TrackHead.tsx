import type { ReactNode } from "react";
import { textWidth } from "../lib/songMap";
import { Icon, type IconName } from "../ui/Icon";

/** The label column's grid (tokens.css, .tl-head): the name starts here, 8px stay clear at the right. */
const NAME_X = 36;
const PAD_R = 8;
const GAP = 8;
const NAME_PX = 13;
const DOT_W = 8;

/** The words after a name that still fit whole in a head `headW` wide, else null: they go before the name is ever cut. */
export function fitsAfterName(name: string, words: string, headW: number, endW = 0): boolean {
  return NAME_X + textWidth(name, NAME_PX) + GAP + textWidth(words, NAME_PX) + (endW ? GAP + endW : 0) + PAD_R <= headW;
}
/** How wide the column has to be for this name to show whole on one line (with a status dot beside it). */
export const headWidthFor = (name: string) => Math.ceil(NAME_X + textWidth(name, NAME_PX) + GAP + DOT_W + PAD_R);

interface Props {
  /** what the row is: an icon, or a camera's chip */
  icon: IconName | ReactNode;
  name: string;
  title?: string;
  /** muted words after the name; the caller drops them when they don't fit (`fitsAfterName`) */
  extra?: string | null;
  /** right-aligned: a count, a badge, the ⋯ */
  children?: ReactNode;
  className?: string;
  testId?: string;
}

/** One row's cell in the label column: icon at 12, name at 36, one line, whatever counts or acts at the right. */
export function TrackHead({ icon, name, title, extra, children, className, testId }: Props) {
  return (
    <div className={`tl-head${className ? ` ${className}` : ""}`} data-testid={testId}>
      <span className="tl-head-icon">{typeof icon === "string" ? <Icon name={icon as IconName} /> : icon}</span>
      <span className="tl-head-name" title={title}>
        {name}
        {extra && <span className="tl-head-extra">{` ${extra}`}</span>}
      </span>
      {children && <span className="tl-head-end">{children}</span>}
    </div>
  );
}

/** A state of a row as a dot, its words in the tooltip and for a screen reader. */
export function HeadDot({ tone, label }: { tone: "ok" | "review" | "manual" | "failed" | "running" | "offline"; label: string }) {
  return (
    <span className={`lane-dot ${tone}`} title={label}>
      <span className="sr-only">{label}</span>
    </span>
  );
}

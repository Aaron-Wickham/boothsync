import { useContext, type ReactNode } from "react";
import { isFolded, minPx, rowPx, rowVar, RowToolsContext, type RowId } from "../lib/laneSizes";
import { textWidth } from "../lib/songMap";
import { IconButton } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { LaneGrip } from "./LaneGrip";

/** The label column's grid (tokens.css, .tl-head): the name starts here, 8px stay clear at the right. */
const NAME_X = 48;
const PAD_R = 8;
const GAP = 8;
const NAME_PX = 13;
const DOT_W = 8;

/** The words after a name that still fit whole in a head `headW` wide, else null: they go before the name is ever cut. */
export function fitsAfterName(name: string, words: string, headW: number, endW = 0): boolean {
  return NAME_X + textWidth(name, NAME_PX) + GAP + textWidth(words, NAME_PX) + (endW ? GAP + endW : 0) + PAD_R <= headW;
}
/** How many lines the name takes in a head `headW` wide, with `endW` px kept at its right: words stay whole while they fit. */
export function nameLines(name: string, headW: number, endW = 0, fontPx = NAME_PX): number {
  const room = Math.max(fontPx, headW - NAME_X - PAD_R - GAP - DOT_W - (endW ? GAP + endW : 0));
  let lines = 1;
  let x = 0;
  for (const word of name.split(/\s+/).filter(Boolean)) {
    const w = textWidth(word, fontPx);
    const at = x ? x + textWidth(" ", fontPx) : 0;
    if (at + w <= room) x = at + w;
    else {
      if (x) lines++;
      const over = Math.ceil(w / room) - 1; // a word wider than the column breaks
      lines += over;
      x = w - over * room;
    }
  }
  return lines;
}
/** How wide the column has to be for this name to show whole on one line (with a status dot beside it). */
export const headWidthFor = (name: string) => Math.ceil(NAME_X + textWidth(name, NAME_PX) + GAP + DOT_W + PAD_R);

interface Props {
  /** the row this heads: with it (and the timeline's row tools) the head folds the row and its bottom edge sizes it */
  row?: RowId;
  /** what the row is: an icon, or a camera's chip */
  icon: IconName | ReactNode;
  name: string;
  /** what the head shows in place of `name` ("53 cuts"); its buttons still say `name` */
  shown?: string;
  title?: string;
  /** muted words after the name; the caller drops them when they don't fit (`fitsAfterName`) */
  extra?: string | null;
  /** right-aligned: a count, a badge, the ⋯ */
  children?: ReactNode;
  className?: string;
  testId?: string;
}

/** The chevron at the left of a row's head: folds the row to a line with its name, and opens it again as tall as it was. */
export function FoldButton({ what, folded, onToggle }: { what: string; folded: boolean; onToggle: () => void }) {
  return (
    <IconButton label={folded ? `Open ${what}` : `Collapse ${what}`} className="tl-fold" aria-expanded={!folded} onClick={onToggle}>
      <Icon name={folded ? "chevronRight" : "chevronDown"} size={14} />
    </IconButton>
  );
}

/** One row's cell in the label column: the chevron at 4, icon at 24, name at 48, one line, whatever counts or acts at the right. */
export function TrackHead({ row, icon, name, shown, title, extra, children, className, testId }: Props) {
  const tools = useContext(RowToolsContext);
  const folded = !!row && !!tools && isFolded(tools.sizes, row);
  const lent = row === "music" ? (tools?.lent ?? 0) : 0;
  return (
    <div className={`tl-head${className ? ` ${className}` : ""}`} data-testid={testId} data-folded={folded || undefined}>
      {row && tools && <FoldButton what={`the ${name} row`} folded={folded} onToggle={() => tools.toggleFold(row)} />}
      <span className="tl-head-icon">{typeof icon === "string" ? <Icon name={icon as IconName} /> : icon}</span>
      <span className="tl-head-name" title={title}>
        {shown ?? name}
        {extra && <span className="tl-head-extra">{` ${extra}`}</span>}
      </span>
      {children && <span className="tl-head-end">{children}</span>}
      {row && tools && !folded && <LaneGrip name={name} px={rowPx(tools.sizes, row) + lent} min={minPx(tools.sizes, row)} cssVar={rowVar(row, tools.cameraIds)} onChange={(px) => tools.setRow(row, px === null ? null : px - lent)} />}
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

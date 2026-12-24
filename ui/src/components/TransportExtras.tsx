import { useId, useRef, useState, type ReactNode } from "react";
import type { Density } from "../lib/laneSizes";
import { Button, IconButton } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { Popover } from "../ui/Popover";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Switch } from "../ui/Switch";

/** The one undo history, as the transport shows it (the same functions ⌘Z / ⇧⌘Z call). */
export interface TransportHistory {
  undoLabel: string | null;
  redoLabel: string | null;
  undo: () => void;
  redo: () => void;
}

/** One of the two: its name stays "Undo" / "Redo"; the title says what, or why there is nothing. */
function HistoryButton({ name, icon, what, onClick }: { name: "Undo" | "Redo"; icon: IconName; what: string | null; onClick: () => void }) {
  const why = useId();
  const none = `Nothing to ${name.toLowerCase()}`;
  return (
    <>
      <IconButton label={name} title={what ? `${name} ${what}` : none} aria-describedby={what ? undefined : why} disabled={!what} onClick={onClick}>
        <Icon name={icon} />
      </IconButton>
      {!what && (
        <span id={why} className="sr-only">
          {none}
        </span>
      )}
    </>
  );
}

/** Undo and Redo, at the left of the transport on every step. */
export function HistoryButtons({ history }: { history: TransportHistory }) {
  return (
    <div className="transport-group transport-history">
      <HistoryButton name="Undo" icon="undo" what={history.undoLabel} onClick={history.undo} />
      <HistoryButton name="Redo" icon="redo" what={history.redoLabel} onClick={history.redo} />
    </div>
  );
}

/** Everything about how the screen looks, behind one button at the right of the transport. */
export function ViewMenu({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button ref={anchor} size="sm" variant="ghost" className="transport-view" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((o) => !o)}>
        <Icon name="tune" />
        View
      </Button>
      {open && (
        <Popover anchorRef={anchor} open onClose={() => setOpen(false)} label="View">
          <div className="view-menu">{children}</div>
        </Popover>
      )}
    </>
  );
}

export interface ShowToggles {
  /** possible drops in the analysis */
  suggested: number;
  showSuggested: boolean;
  onSuggested: (on: boolean) => void;
  showWarnings: boolean;
  onWarnings: (on: boolean) => void;
}

/** What the Sections row draws besides the sections and drops. */
export function ShowSwitches({ t }: { t: ShowToggles }) {
  return (
    <>
      <Switch label={`Possible drops (${t.suggested})`} checked={t.showSuggested} onChange={() => t.onSuggested(!t.showSuggested)} />
      <Switch label="Beat warnings" checked={t.showWarnings} onChange={() => t.onWarnings(!t.showWarnings)} />
    </>
  );
}

const DENSITY_OPTIONS: RadioOption<Density | null>[] = [
  { value: "S", label: "S", title: "Short lanes" },
  { value: "M", label: "M", title: "Medium lanes" },
  { value: "L", label: "L", title: "Tall lanes" },
];

/** S / M / L for the Music, Cuts and camera lanes (null: a size in between, from ⌥ + scroll or a drag). */
export function LaneHeight({ value, onChange }: { value: Density | null; onChange: (d: Density) => void }) {
  return (
    <div className="view-row" title="⌥ + scroll works too; drag a lane's bottom edge for just that lane">
      <span>Lane height</span>
      <Segmented<Density | null> label="Lane height" size="sm" options={DENSITY_OPTIONS} value={value} onChange={(d) => d && onChange(d)} />
    </div>
  );
}

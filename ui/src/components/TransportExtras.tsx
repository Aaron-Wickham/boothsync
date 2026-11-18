import { useId } from "react";
import { MenuButton } from "../ui/Menu";

/** The one undo history, as the transport shows it (the same functions ⌘Z / ⇧⌘Z call). */
export interface TransportHistory {
  undoLabel: string | null;
  redoLabel: string | null;
  undo: () => void;
  redo: () => void;
}

/** ↶ Undo / ↷ Redo. The name stays "Undo" / "Redo"; the title says what, or why there is nothing. */
export function HistoryButtons({ history }: { history: TransportHistory }) {
  const { undoLabel, redoLabel } = history;
  const undoWhy = useId();
  const redoWhy = useId();
  return (
    <div className="row transport-history">
      <button
        type="button"
        className="btn ghost icon-btn"
        aria-label="Undo"
        title={undoLabel ? `Undo ${undoLabel}` : "Nothing to undo"}
        aria-describedby={undoLabel ? undefined : undoWhy}
        disabled={!undoLabel}
        onClick={history.undo}
      >
        <span aria-hidden="true">↶</span>
      </button>
      {!undoLabel && (
        <span id={undoWhy} className="sr-only">
          Nothing to undo
        </span>
      )}
      <button
        type="button"
        className="btn ghost icon-btn"
        aria-label="Redo"
        title={redoLabel ? `Redo ${redoLabel}` : "Nothing to redo"}
        aria-describedby={redoLabel ? undefined : redoWhy}
        disabled={!redoLabel}
        onClick={history.redo}
      >
        <span aria-hidden="true">↷</span>
      </button>
      {!redoLabel && (
        <span id={redoWhy} className="sr-only">
          Nothing to redo
        </span>
      )}
    </div>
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

/** View ▾: what the Songs & sections row draws (suggested drops, beat warnings). One quiet menu instead of two
 * always-on checkboxes; each item toggles and the menu stays open. */
export function ShowTogglesRow({ t }: { t: ShowToggles }) {
  const off = (t.showSuggested ? 0 : 1) + (t.showWarnings ? 0 : 1);
  return (
    <MenuButton
      label="View"
      className="transport-view"
      triggerClass="btn ghost"
      trigger={
        <>
          View{off ? ` · ${2 - off} of 2` : ""}{" "}
          <span className="caret" aria-hidden="true">
            ▾
          </span>
        </>
      }
      triggerLabel="View options"
      items={[
        { label: "Suggested drops", detail: `(${t.suggested})`, checked: t.showSuggested, keep: true, onSelect: () => t.onSuggested(!t.showSuggested) },
        { label: "Beat warnings", checked: t.showWarnings, keep: true, onSelect: () => t.onWarnings(!t.showWarnings) },
      ]}
    />
  );
}

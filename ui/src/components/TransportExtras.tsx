import { Icon } from "../ui/Icon";
import { useId } from "react";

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
        <Icon name="undo" />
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
        <Icon name="redo" />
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

/** What the Songs & sections row draws (suggested drops, beat warnings): two toggle chips in the toolbar. */
export function ShowTogglesRow({ t }: { t: ShowToggles }) {
  return (
    <span className="row transport-view" role="group" aria-label="View">
      <button
        type="button"
        className={`chip-toggle${t.showSuggested ? " on" : ""}`}
        aria-pressed={t.showSuggested}
        aria-label={`Suggested drops (${t.suggested})`}
        title={`Show suggested drops (${t.suggested})`}
        onClick={() => t.onSuggested(!t.showSuggested)}
      >
        Possible drops <span className="mono">{t.suggested}</span>
      </button>
      <button type="button" className={`chip-toggle${t.showWarnings ? " on" : ""}`} aria-pressed={t.showWarnings} title="Show beat warnings" onClick={() => t.onWarnings(!t.showWarnings)}>
        Beat warnings
      </button>
    </span>
  );
}

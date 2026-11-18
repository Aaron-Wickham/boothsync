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
        className="btn ghost"
        aria-label="Undo"
        title={undoLabel ? `Undo ${undoLabel}` : "Nothing to undo"}
        aria-describedby={undoLabel ? undefined : undoWhy}
        disabled={!undoLabel}
        onClick={history.undo}
      >
        <span aria-hidden="true">↶</span> Undo
      </button>
      {!undoLabel && (
        <span id={undoWhy} className="sr-only">
          Nothing to undo
        </span>
      )}
      <button
        type="button"
        className="btn ghost"
        aria-label="Redo"
        title={redoLabel ? `Redo ${redoLabel}` : "Nothing to redo"}
        aria-describedby={redoLabel ? undefined : redoWhy}
        disabled={!redoLabel}
        onClick={history.redo}
      >
        <span aria-hidden="true">↷</span> Redo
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

/** "Show suggested drops (n)" and "Show beat warnings": what the Songs & sections row draws. */
export function ShowTogglesRow({ t }: { t: ShowToggles }) {
  return (
    <div className="row transport-shows">
      <label className="transport-check">
        <input type="checkbox" checked={t.showSuggested} onChange={(e) => t.onSuggested(e.target.checked)} />
        {`Show suggested drops (${t.suggested})`}
      </label>
      <label className="transport-check">
        <input type="checkbox" checked={t.showWarnings} onChange={(e) => t.onWarnings(e.target.checked)} />
        Show beat warnings
      </label>
    </div>
  );
}

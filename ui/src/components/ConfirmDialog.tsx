import { useEffect, useId, useRef, type ReactNode } from "react";
import { useDialogFocus } from "../lib/dialog";

interface Props {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** Shown above the buttons when the confirmed action failed. */
  error?: string | null;
  busy?: boolean;
  /** Confirm button text while busy, e.g. "Replacing…". */
  busyLabel?: string;
  /** "danger" (default) fills the confirm button red; "default" for a non-destructive choice. */
  tone?: "danger" | "default";
  /** Defaults to "Cancel". It keeps the initial focus either way. */
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Modal confirm. Focus starts on Cancel; the filled danger button is allowed only here (DESIGN.md). */
export default function ConfirmDialog({ title, children, confirmLabel, busyLabel, error, busy, tone = "danger", cancelLabel = "Cancel", onConfirm, onCancel }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useDialogFocus(ref);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div ref={ref} className="panel dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
        <h2 id={titleId}>{title}</h2>
        <p id={bodyId}>{children}</p>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <div className="row dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className={tone === "danger" ? "btn danger" : "btn"} disabled={busy} onClick={onConfirm}>
            {busy && busyLabel ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useId, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";
import { normalizePath } from "../lib/path";

interface Props {
  /** Visible label above the field. */
  label: string;
  placeholder: string;
  disabled?: boolean;
  /** Focus the field on mount (when it was just revealed). */
  autoFocus?: boolean;
  /** Esc in the field: fold it away. */
  onCancel?: () => void;
  /** Reject to show the error under the field; resolve to clear it, or resolve "keep" to leave the text (the user backed out). */
  onSubmit: (path: string) => Promise<void | "keep">;
}

/** A mono paste-a-path field with an Add button. Enter submits. */
export default function PathInput({ label, placeholder, disabled, autoFocus, onCancel, onSubmit }: Props) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errId = useId();
  const inputId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const path = normalizePath(value);
    if (!path || busy) return;
    setBusy(true);
    setError(null);
    try {
      if ((await onSubmit(path)) !== "keep") setValue("");
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "not_found"
          ? `No file or folder at ${path}. Check the drive is connected and the path has no quotes.`
          : describeError(err, "Couldn't use that path. Try again."),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="path-input" onSubmit={submit}>
      <label className="field-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="row">
        <input
          id={inputId}
          className="input mono grow"
          aria-describedby={error ? errId : undefined}
          aria-invalid={error ? true : undefined}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          onKeyDown={(e) => {
            if (e.key === "Escape" && onCancel) {
              e.stopPropagation();
              onCancel();
            }
          }}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="submit" className="btn" disabled={disabled || busy || !value.trim()}>
          {busy ? "Adding…" : "Add"}
        </button>
      </div>
      {error && (
        <p id={errId} className="field-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

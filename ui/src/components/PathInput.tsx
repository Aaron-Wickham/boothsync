import { useId, useState, type FormEvent } from "react";
import { ApiError } from "../api/client";
import { describeError } from "../lib/errors";

interface Props {
  /** Accessible name, since the field has no visible label. */
  label: string;
  placeholder: string;
  disabled?: boolean;
  /** Reject to show the error under the field; resolve to clear it. */
  onSubmit: (path: string) => Promise<void>;
}

/** A mono paste-a-path field with an Add button. Enter submits. */
export default function PathInput({ label, placeholder, disabled, onSubmit }: Props) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errId = useId();

  async function submit(e: FormEvent) {
    e.preventDefault();
    const path = value.trim();
    if (!path || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(path);
      setValue("");
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "not_found"
          ? `No file or folder at ${path}. Check the drive is connected.`
          : describeError(err, "Couldn't use that path. Try again."),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="path-input" onSubmit={submit}>
      <div className="row">
        <input
          className="input mono grow"
          aria-label={label}
          aria-describedby={error ? errId : undefined}
          aria-invalid={error ? true : undefined}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <button type="submit" className="btn" disabled={disabled || busy || !value.trim()}>
          {busy ? "Adding…" : "Add"}
        </button>
      </div>
      {error && (
        <p id={errId} className="field-error">
          {error}
        </p>
      )}
    </form>
  );
}

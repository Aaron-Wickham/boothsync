/** A name typed in place, under what it names (a preset or a Look being saved, one being renamed): Return saves, Esc gives up. */
import { useId, useState } from "react";
import { describeError } from "../lib/errors";
import { Button } from "../ui/Button";
import "../styles/nameform.css";

export const NAME_MAX = 40;
export const tidyName = (s: string) => s.trim().replace(/\s+/g, " ");

export function NameForm({ label, initial = "", note, onSave, onClose }: {
  label: string;
  initial?: string;
  /** a line about the name as typed ("Replaces your Late night.") */
  note?: (name: string) => string | null;
  /** rejects with the engine's words */
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const uid = useId();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const tidy = tidyName(name);
  const line = note?.(tidy) ?? null;
  const save = async () => {
    if (!tidy || busy) return;
    if (tidy === initial) return onClose();
    setBusy(true);
    setFail(null);
    try {
      await onSave(tidy);
      onClose();
    } catch (e) {
      setFail(describeError(e, "") || "Try again.");
      setBusy(false);
    }
  };
  return (
    <form
      className="group"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="t-label" htmlFor={`${uid}-name`}>
        {label}
      </label>
      <div className="name-form">
        <input
          id={`${uid}-name`}
          className="input"
          autoFocus
          maxLength={NAME_MAX}
          autoComplete="off"
          value={name}
          aria-describedby={fail || line ? `${uid}-line` : undefined}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            onClose();
          }}
        />
        <Button type="submit" disabled={!tidy || busy}>
          Save
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
      {fail ? (
        <p id={`${uid}-line`} className="field-error" role="alert">
          {fail}
        </p>
      ) : (
        line && (
          <p id={`${uid}-line`} className="t-caption">
            {line}
          </p>
        )
      )}
    </form>
  );
}

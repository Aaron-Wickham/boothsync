/** A number typed on a row, with its unit: Return or leaving the field saves it, Esc puts the old one back. Out of range says the range. */
import { useEffect, useId, useRef, useState } from "react";
import { fieldNumber } from "../lib/videoRecipe";
import { useLayer } from "../ui/layers";
import { Row } from "../ui/Row";

export function NumberInput({ label, name = label, unit, value, min, max, whole, disabled, onSave }: {
  label: string;
  /** the whole accessible name, when the label is short */
  name?: string;
  unit: string;
  value: number | null;
  min: number;
  max: number;
  whole?: boolean;
  disabled?: boolean;
  onSave: (v: number) => void;
}) {
  const id = useId();
  const shown = value === null ? "" : fieldNumber(value);
  const [typed, setTyped] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const read = (text: string): number | null => {
    const n = Number(text.trim().replace(",", "."));
    return text.trim() === "" || !Number.isFinite(n) || n < min || n > max ? null : whole ? Math.round(n) : n;
  };
  // Esc is this field's while a number is being typed in it; the window's own comes after
  useLayer(typed !== null, () => {
    setTyped(null);
    setWrong(false);
  });
  const latest = useRef({ typed, shown, onSave, read });
  latest.current = { typed, shown, onSave, read };
  const commit = () => {
    const l = latest.current;
    if (l.typed === null || l.typed === l.shown) return setTyped(null);
    const n = l.read(l.typed);
    if (n === null) return setWrong(true);
    setTyped(null);
    l.onSave(n);
  };
  // the window closed with a number still in the field: it is kept, as everything else there is
  useEffect(
    () => () => {
      const l = latest.current;
      const n = l.typed === null || l.typed === l.shown ? null : l.read(l.typed);
      if (n !== null) l.onSave(n);
    },
    [],
  );
  return (
    <>
      <Row label={label} aligned htmlFor={id}>
        <span className="number-input">
          <input
            id={id}
            className="input"
            inputMode="decimal"
            autoComplete="off"
            aria-label={name === label ? undefined : name}
            aria-invalid={wrong || undefined}
            aria-describedby={wrong ? `${id}-wrong` : undefined}
            disabled={disabled}
            value={typed ?? shown}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setTyped(e.target.value);
              setWrong(false);
            }}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
            }}
          />
          <span className="t-label">{unit}</span>
        </span>
      </Row>
      {wrong && (
        <p id={`${id}-wrong`} className="field-error" role="alert">
          {`Use a number from ${fieldNumber(min)} to ${fieldNumber(max)}.`}
        </p>
      )}
    </>
  );
}

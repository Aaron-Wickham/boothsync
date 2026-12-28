/**
 * The name field shared by the song map (a song's or a part's Name) and the Export panel's YouTube chapters:
 * ↵ or blur saves, `Esc` puts back the saved name, and typed text is saved when the field goes away.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";

/** engine NAME_MAX: a longer name gets 400 invalid_op */
export const NAME_MAX = 80;

/** A request to focus the Name field (R, double-click, Rename): `token` bumps; `consumed` is the last one served. */
export interface NameFocus {
  token: number;
  consumed: MutableRefObject<number>;
}

export interface NameFieldProps {
  /** the saved name; null = none of its own (the field is empty and shows `placeholder`) */
  name: string | null;
  placeholder: string;
  /** the typed text, raw (the edit trims it; "" goes back to the default name) */
  onSave: (v: string) => void;
  /** focus requests (song map only) */
  focus?: NameFocus;
  /** with no `ariaLabel`: the visible label above the field */
  label?: string;
  /** a field with no visible label (a row in a list): its accessible name */
  ariaLabel?: string;
  /** the most characters taken; absent: a song's (NAME_MAX) */
  maxLength?: number;
  disabled?: boolean;
  /** id of the line that says why it is disabled */
  describedBy?: string;
  /** after Esc: the field blurs and this puts focus back (none: focus stays in the field) */
  onEscape?: () => void;
}

/** Name `.input`: ↵ or blur saves, `Esc` reverts, empty restores the default. Key it per item: typed text belongs to that item. */
export function NameField({ name, placeholder, onSave, focus, label = "Name", ariaLabel, maxLength = NAME_MAX, disabled, describedBy, onEscape }: NameFieldProps) {
  const [value, setValue] = useState(name ?? "");
  const input = useRef<HTMLTextAreaElement>(null);
  const skipBlur = useRef(false);
  // typed text belongs to this item: it is saved here on blur, ↵, or when the field goes away
  // (another item selected, a drop clicked, the step left), never to the next item.
  const latest = useRef({ value, name, onSave });
  latest.current = { value, name, onSave };
  const saved = useRef(name ?? "");
  useEffect(() => {
    if (saved.current === (name ?? "")) return; // as it was drawn: something may have been typed since
    saved.current = name ?? "";
    setValue(name ?? "");
  }, [name]);
  useEffect(
    () => () => {
      const l = latest.current;
      if (l.value.trim() !== saved.current) l.onSave(l.value);
    },
    [],
  );
  useLayoutEffect(() => {
    // on mount too: a double-click selects the song and asks for its field in one go
    if (focus && focus.token > focus.consumed.current) {
      focus.consumed.current = focus.token;
      input.current?.focus();
      input.current?.select();
    }
  }, [focus]);
  const commit = () => {
    if (value.trim() === saved.current) return;
    saved.current = value.trim();
    onSave(value);
  };
  const field = (
    // a textarea that grows to a second line, so a long name shows whole (↵ still saves: no line breaks)
    <textarea
      ref={input}
      className="input name-input"
      rows={1}
      value={value}
      placeholder={placeholder}
      maxLength={maxLength}
      aria-label={ariaLabel}
      disabled={disabled}
      aria-describedby={describedBy}
      onChange={(e) => setValue(e.target.value.replace(/\n/g, " "))}
      onBlur={() => {
        if (skipBlur.current) skipBlur.current = false;
        else commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          skipBlur.current = true;
          commit();
          input.current?.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          setValue(name ?? "");
          latest.current.value = name ?? ""; // reverted: nothing to save when the field goes away
          if (!onEscape) return; // focus stays in the field
          skipBlur.current = true;
          input.current?.blur();
          onEscape();
        }
      }}
    />
  );
  if (ariaLabel) return field;
  return (
    <label className="stack-tight name-field">
      <span className="muted">{label}</span>
      {field}
    </label>
  );
}

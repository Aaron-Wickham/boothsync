import { useRef, type ComponentProps } from "react";

/** A number to type with its unit in the same box. A press on the unit is a press on the number. `wide`: room for a unit that is a word, or a long number. */
export function NumberBox({ unit, wide, ...input }: { unit?: string; wide?: boolean } & Omit<ComponentProps<"input">, "className" | "ref">) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <span
      className={wide ? "input number-box wide" : "input number-box"}
      onPointerDown={(e) => {
        if (e.target === field.current) return;
        e.preventDefault(); // the number keeps the focus it is given here
        field.current?.focus();
      }}
    >
      <input ref={field} inputMode="decimal" autoComplete="off" {...input} />
      {unit && <span className="number-unit">{unit}</span>}
    </span>
  );
}

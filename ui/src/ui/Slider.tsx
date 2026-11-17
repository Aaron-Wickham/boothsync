import { useId } from "react";

export interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** Fires on pointer up and on Enter. */
  onCommit?: (v: number) => void;
  disabled?: boolean;
  describedBy?: string;
  /** Spoken value (aria-valuetext), e.g. "40 percent". */
  valueText?: string;
  /** Adds a numeric input named "{label} value". */
  withNumber?: boolean;
}

/** A labelled range input, optionally with a number field beside it. */
export function Slider({ label, value, min, max, step, onChange, onCommit, disabled, describedBy, valueText, withNumber }: SliderProps) {
  const id = useId();
  return (
    <div className="slider">
      <input
        id={id}
        className="slider-range"
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-describedby={describedBy}
        aria-valuetext={valueText}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={() => onCommit?.(value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onCommit?.(value);
        }}
      />
      {withNumber ? (
        <input
          className="input slider-number"
          type="number"
          aria-label={`${label} value`}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-describedby={describedBy}
          onChange={(e) => {
            if (e.target.value !== "") onChange(Number(e.target.value));
          }}
          onBlur={() => onCommit?.(value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommit?.(value);
          }}
        />
      ) : null}
    </div>
  );
}

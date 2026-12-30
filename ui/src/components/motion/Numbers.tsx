/**
 * The numbers' rows: one number of Motion per line, built from the engine's own list (GET /api/motion `fields`: its
 * range, steps and options). An amount is a slider with the number beside it to type; a choice is a segmented row, or
 * tiles where a small picture says it better. A row that does nothing yet is off, with the reason once under it.
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import type { MotionField, PartKind } from "../../api/types";
import { inSentence } from "../../lib/editPanel";
import { hasNeed, snapTo, type MotionNumbers, type NumberKey, type NumberValue } from "../../lib/motionNumbers";
import { kindWord } from "../../lib/songMap";
import { Button, IconButton } from "../../ui/Button";
import { ChoiceTiles } from "../../ui/ChoiceTiles";
import { Icon } from "../../ui/Icon";
import { NumberBox } from "../../ui/NumberBox";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Slider } from "../../ui/Slider";
import { Why } from "../EditControls";

/** The short words on the row; the engine's own label is the tooltip. */
const SHORT: Partial<Record<NumberKey, string>> = {
  punch_pct: "Punch", punch_beats: "Punch length", drop_in: "Way in", drop_in_s: "Way in lasts", light: "Lights", light_pct: "Brightness", light_beats: "Lights last",
  pulse_pct: "Pulse", pulse_every: "Pulse on", pulse_kinds: "Pulse in", shake: "Handheld", shake_speed: "Sway speed", pan_pct: "Slow pan", aim: "Aim",
  direction: "Direction", ease: "Feel", split_pct: "Color split",
};
const nameOf = (f: MotionField) => SHORT[f.key as NumberKey] ?? f.label;
const UNIT: Record<string, string> = { Hz: "a sec", s: "sec", "% a second": "% a sec" };
const unitOf = (f: MotionField) => (f.unit ? (UNIT[f.unit] ?? f.unit) : "");
/** "1 beat", "2 beats" */
const unitFor = (v: number, unit: string) => (v === 1 && unit === "beats" ? "beat" : unit);
const withUnit = (v: number, unit: string) => (unit.startsWith("%") ? `${v}${unit}` : `${v} ${unitFor(v, unit)}`.trim());

const GROUPS: { title: string; keys: NumberKey[] }[] = [
  { title: "On the drop", keys: ["punch_pct", "punch_beats", "drop_in", "drop_in_s", "light", "light_pct", "light_beats"] },
  { title: "On the beat", keys: ["pulse_pct", "pulse_every", "pulse_kinds"] },
  { title: "Camera feel", keys: ["shake", "shake_speed", "pan_pct", "aim"] },
  { title: "Color split", keys: ["split_pct"] },
];

/** What to do for the rows that need another one on. */
const NEED: Partial<Record<string, string>> = {
  punch_pct: "Turn up Punch first.",
  pulse_pct: "Turn up Pulse first.",
  shake: "Turn up Handheld first.",
  drop_in: "Pick Flash or Whip first.",
  light: "Pick Flash or Strobe first.",
};

export interface RowState {
  disabled: boolean;
  describedBy?: string;
}

/** An amount: name, slider, the number to type, its unit. */
export function AmountRow({ label, name = label, title, lead, field, unit, value, mixed, off, rest, onDrag, onCommit, onReset, disabled, describedBy }: RowState & {
  label: string;
  /** its name for a screen reader, when the label alone doesn't say what it is ("Drop zoom") */
  name?: string;
  title?: string;
  /** before the label: a camera's number */
  lead?: ReactNode;
  field: Pick<MotionField, "min" | "max" | "step">;
  unit: string;
  value: number;
  /** the sections picked differ */
  mixed?: boolean;
  /** it does nothing yet (the reason is in `describedBy`) */
  off?: boolean;
  /** a grade's move, either way from this value: no fill, and a double-click on its name goes back to it */
  rest?: number;
  /** every step of a drag; the number follows it */
  onDrag?: (v: number) => void;
  onCommit: (v: number) => void;
  /** back to the level below; absent when this level has none of its own */
  onReset?: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ from: number; v: number } | null>(null);
  const no = disabled || off;
  const shownUnit = rest === undefined ? unit : ""; // a grade's numbers stand bare, in one line
  const send = (v: number) => {
    setMoving(null);
    if (v !== value || mixed) onCommit(v);
  };
  // the value changed under it (saved, undone): the number shows that
  if (moving && (disabled || moving.from !== value)) setMoving(null);
  const done = () => {
    if (typed === null) return;
    const digits = typed.replace(/[^\d.,-]/g, "").replace(",", ".");
    const v = /\d/.test(digits) ? Number(digits) : NaN; // words, no number: the old value stays
    setTyped(null);
    if (Number.isFinite(v)) send(snapTo(v, field));
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") done();
    else if (e.key === "Escape" && typed !== null) {
      e.stopPropagation();
      setTyped(null);
    }
  };
  return (
    <div className={["amount", lead != null && "lead", off && "off"].filter(Boolean).join(" ")}>
      {lead}
      <span className="t-label" title={title ?? (rest !== undefined ? "Double-click for no change" : undefined)} onDoubleClick={rest !== undefined && !no ? () => send(rest) : undefined}>
        {label}
      </span>
      <Slider label={name} fill={rest === undefined} value={value} min={field.min} max={field.max ?? 100} step={field.step} text={mixed ? "Mixed" : withUnit(value, unit)} disabled={no} describedBy={describedBy} onChange={onDrag && ((v) => (setMoving({ from: value, v }), onDrag(v)))} onCommit={send} />
      <span className="amount-value">
        <NumberBox
          unit={mixed ? "mixed" : unitFor(moving?.v ?? value, shownUnit)}
          wide={mixed || (shownUnit !== "" && shownUnit !== "%")}
          aria-label={`${name}, number`}
          aria-describedby={describedBy}
          value={typed ?? (mixed ? "" : String(moving?.v ?? value))}
          disabled={no}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={done}
        />
        {onReset && <ResetButton name={name} onClick={onReset} disabled={disabled} describedBy={describedBy} />}
      </span>
    </div>
  );
}

const ResetButton = ({ name, onClick, disabled, describedBy }: RowState & { name: string; onClick: () => void }) => (
  <IconButton label={`Reset ${name}`} title="Same as the level above again" disabled={disabled} aria-describedby={describedBy} onClick={onClick}>
    <Icon name="reset" />
  </IconButton>
);

/** How a zoom goes from its start (bottom left) to its end (top right). */
const FEEL: Record<string, string> = {
  linear: "M3 13 21 3", ease_in: "M3 13C14 13 19 10 21 3", ease_out: "M3 13C5 6 10 3 21 3", ease_in_out: "M3 13C13 13 11 3 21 3", snap: "M3 13C4 4 5 3 8 3H21",
};
/** Two or three cuts, each zooming in (rising) or out (falling). */
const WAYS: Record<string, string> = { music: "M3 10 8 6M8 13 13 3M13 3 21 9", in: "M3 13 11 3M13 13 21 3", out: "M3 3 11 13M13 3 21 13", alternate: "M3 13 12 3 21 13" };
const pictureOf = (key: string, v: number | string) => {
  const d = (key === "ease" ? FEEL : key === "direction" ? WAYS : null)?.[String(v)];
  return d && (
    <svg width="24" height="16" viewBox="0 0 24 16">
      <path d={d} />
    </svg>
  );
};

/** One of a few (or, for `choices`, any of them). */
function ChoiceLine({ field, value, off, kinds, onCommit, onReset, disabled, describedBy }: RowState & {
  field: MotionField;
  /** null: the sections picked differ */
  value: NumberValue | null;
  off?: boolean;
  /** the section types worth offering */
  kinds: PartKind[];
  onCommit: (v: NumberValue) => void;
  onReset?: () => void;
}) {
  const label = nameOf(field);
  const options = field.options ?? [];
  const no = disabled || off;
  const drawn = options.some((o) => pictureOf(field.key, o.value));
  const picked = Array.isArray(value) ? value : [];
  return (
    <div className={["choice-line", drawn && "stacked", off && "off"].filter(Boolean).join(" ")}>
      <span className="t-label" title={field.label}>
        {label}
      </span>
      {field.type === "choices" ? (
        <div className="kind-chips" role="group" aria-label={label} aria-describedby={describedBy}>
          {options
            .filter((o) => kinds.includes(o.value as PartKind) || picked.includes(String(o.value)))
            .map((o) => {
              const on = picked.includes(String(o.value));
              return (
                <Button key={String(o.value)} size="sm" aria-pressed={on} disabled={no} onClick={() => onCommit(options.map((x) => String(x.value)).filter((x) => (x === o.value ? !on : picked.includes(x))))}>
                  {o.label}
                </Button>
              );
            })}
        </div>
      ) : drawn ? (
        <ChoiceTiles
          label={label}
          columns={options.length > 4 ? 3 : 2}
          options={options.map((o) => ({ value: o.value, label: o.label, icon: pictureOf(field.key, o.value) }))}
          value={value as number | string | null}
          onChange={onCommit}
          disabled={no}
          describedBy={describedBy}
        />
      ) : (
        <Segmented label={label} options={options.map((o) => ({ value: o.value as number | string | null, label: o.label }))} value={value as number | string | null} onChange={(v) => v !== value && onCommit(v!)} disabled={no} describedBy={describedBy} />
      )}
      {onReset && <ResetButton name={label} onClick={onReset} disabled={disabled} describedBy={describedBy} />}
    </div>
  );
}

export interface NumbersProps extends RowState {
  fields: MotionField[];
  /** every place picked, as numbers: one, or a range's sections or cuts */
  numbers: MotionNumbers[];
  /** the section types in the song map (which can pulse) */
  kinds: PartKind[];
  /** a drop falls here: the drop's numbers mean something */
  drop: boolean;
  /** one section or cut: which section types pulse is not its business */
  single: boolean;
  onChange: (key: NumberKey, v: NumberValue, what: string) => void;
  /** the numbers this level sets itself */
  own: (key: NumberKey) => boolean;
  onReset: (key: NumberKey, what: string) => void;
}

/** One number's row, whatever it is; null for one the engine doesn't have. */
export function NumberRow({ p, name, whyId }: { p: NumbersProps; name: NumberKey; whyId?: string }) {
  const field = p.fields.find((f) => f.key === name);
  if (!field) return null;
  const label = nameOf(field);
  const first = p.numbers[0][name];
  const mixed = p.numbers.some((n) => JSON.stringify(n[name]) !== JSON.stringify(first));
  const off = !p.numbers.some((n) => hasNeed(n, field));
  const row = { off, disabled: p.disabled, describedBy: p.describedBy ?? (off ? whyId : undefined), onReset: p.own(name) ? () => p.onReset(name, `${label} reset`) : undefined };
  if (field.type === "number")
    return <AmountRow {...row} label={name === "split_pct" ? "Strength" : label} name={label} title={field.label} field={field} unit={unitOf(field)} value={first as number} mixed={mixed} onCommit={(v) => p.onChange(name, v, `${label} ${withUnit(v, unitOf(field))}`)} />;
  const words = (v: NumberValue) => inSentence(Array.isArray(v) ? v.map((k) => kindWord(k as PartKind)).join(", ") || "nothing" : (field.options?.find((o) => o.value === v)?.label ?? String(v)));
  return <ChoiceLine {...row} field={field} value={mixed ? null : (first as NumberValue)} kinds={p.kinds} onCommit={(v) => p.onChange(name, v, `${label}: ${words(v)}`)} />;
}

/** What a group of numbers does now, as its row's value: "Punch, flash", "Off", "Mixed" when the places picked differ. */
function says(p: NumbersProps, title: string): string {
  const one = (n: MotionNumbers): string => {
    const on = {
      "On the drop": [n.punch_pct > 0 && "Punch", n.drop_in !== "cut" && n.drop_in, n.light !== "off" && (n.light === "flash" ? "light flash" : n.light)],
      "On the beat": [n.pulse_pct > 0 && `Pulse ${n.pulse_pct}%`],
      "Camera feel": [n.shake > 0 && "Handheld", n.pan_pct > 0 && "slow pan"],
      "Color split": [n.split_pct > 0 && `${n.split_pct}%`],
    }[title]!.filter(Boolean).join(", ");
    return on ? on[0].toUpperCase() + on.slice(1) : "Off";
  };
  const all = new Set(p.numbers.map(one));
  return all.size > 1 ? "Mixed" : [...all][0];
}

/** On the drop, On the beat, Camera feel, Colour split. */
export function NumberGroups(p: NumbersProps) {
  const uid = useId();
  return (
    <>
      {GROUPS.map((g) => {
        const atDrop = g.title === "On the drop" || g.title === "Color split";
        const keys = g.keys.filter((k) => p.fields.some((f) => f.key === k) && !(p.single && k === "pulse_kinds"));
        if (!keys.length || (atDrop && !p.drop)) return null;
        return (
          <Section key={g.title} title={g.title} value={says(p, g.title)}>
            {keys.map((k, i) => {
              const f = p.fields.find((x) => x.key === k)!;
              const whyId = `${uid}-${f.needs}`;
              // the reason once, under the last of the rows it is for
              const last = f.needs && !p.disabled && !p.numbers.some((n) => hasNeed(n, f)) && p.fields.find((x) => x.key === keys[i + 1])?.needs !== f.needs;
              return (
                <div key={k}>
                  <NumberRow p={p} name={k} whyId={whyId} />
                  {last && <Why id={whyId}>{NEED[f.needs!] ?? "Turn that on first."}</Why>}
                </div>
              );
            })}
            {keys.some((k) => p.fields.find((f) => f.key === k)?.mp4_only) && <p className="t-caption">Saved MP4 only</p>}
          </Section>
        );
      })}
    </>
  );
}

/** The pieces every level of the Cuts panel shares: Cut every, the source line, Set mix / Own mix, a button with its reason. */
import { Icon, type IconName } from "../../ui/Icon";
import { createContext, useContext, useId, type ReactNode } from "react";
import type { AnalysisData, PartKind } from "../../api/types";
import { reachable, reachReason } from "../../lib/cutsEdit";
import { scopeWords, type LadderScope } from "../../lib/ladder";
import { PART_RATES } from "../../lib/editPanel";
import { Button, IconButton } from "../../ui/Button";
import { Row } from "../../ui/Row";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Note } from "../Note";
import { MixEditor, Why, type MixCam } from "../EditControls";

/** No option matches: a range whose sections differ ("Mixed"). */
export const MIXED = -1;
export type RatePick = number | null;

const RESET = " · Reset";

/** Whose ladder the levels are in, and its song map (the Cuts and Motion panels provide it): a clip's says "whole clip" and has no song or section type level. */
export const LadderScopeContext = createContext<{ scope: LadderScope; data: Pick<AnalysisData, "songs" | "parts" | "drops"> | null }>({ scope: "set", data: null });
export const useLadderScope = () => useContext(LadderScopeContext).scope;

/** "from Whole set" → "Same as the whole set"; null when the line names no level above. */
export function sameAsWords(text: string): string | null {
  const m = text.match(/· from ([^·]+?)\s*(?:·|$)/);
  if (!m) return null;
  const from = m[1].trim();
  return `Same as ${/^whole /i.test(from) ? `the ${from.toLowerCase()}` : /^all /i.test(from) ? from.toLowerCase() : from}`;
}

/**
 * Where a value comes from, said short: "Own setting" with Reset for a level's own value, "Same as the whole
 * set" for one it follows (`quiet`: nothing shown, the control already says it). The full line
 * ("Cut every 8 beats · from all drops") stays for screen readers and as the tooltip.
 */
export function Source({ text: raw, note, onReset, disabled, describedBy, quiet }: { text: string; note?: string; onReset?: () => void; disabled?: boolean; describedBy?: string; quiet?: boolean }) {
  const { scope, data } = useContext(LadderScopeContext);
  const text = scopeWords(raw, scope, data);
  const custom = text.endsWith(RESET);
  const body = custom ? text.slice(0, -RESET.length) : text;
  const full = note ? `${body} · ${note}` : body;
  const short = custom ? "Own setting" : quiet ? null : sameAsWords(body);
  return (
    <p className={short ? "source" : "source sr-only"} title={full}>
      {short && (
        <span className="t-caption" aria-hidden="true">
          {short}
        </span>
      )}
      <span className="sr-only">{full}</span>
      {custom && onReset && (
        <Button variant="ghost" size="sm" disabled={disabled} aria-describedby={describedBy} onClick={onReset}>
          <Icon name="reset" />
          Reset
        </Button>
      )}
    </p>
  );
}

/** A summary row's way back to the level above: there only while the level has a setting of its own (`text` as `Source` takes it). */
export const RowReset = ({ name, text, onReset, disabled, describedBy }: { name: string; text: string; onReset: () => void; disabled?: boolean; describedBy?: string }) =>
  text.endsWith(RESET) ? (
    <IconButton label={`Reset ${name}`} title="Same as the level above again" disabled={disabled} aria-describedby={describedBy} onClick={onReset}>
      <Icon name="reset" />
    </IconButton>
  ) : null;

/** Which row was open, kept per panel: the whole set's rows, and those of the levels under it. */
export const rowsKey = (panel: "cuts" | "motion", set: boolean, scope: LadderScope) => `boothsync:${scope === "clip" ? "clip-" : ""}${panel}:${set ? "set-row" : "row"}`;

/** "Every 8 beats" as a row's value: "8 beats", "16 to 2 beats", "Mixed". */
export const beatsValue = (r: { beats: unknown; ramp?: [number, number] | null }) => (typeof r.beats === "number" ? `${r.beats} beats` : r.beats === "ramp" && r.ramp ? `${r.ramp[0]} to ${r.ramp[1]} beats` : "Mixed");

/** What the rate means since the pace varies: shots run half to twice it, about it on average. */
export const RATE_HELP = "Shots run ½× to 2× this, about this on average.";

/** A level's rate under its title, "Cut about every" (the setting's name stays "Cut every" for screen readers). */
export const RateSection = ({ value, reset, hold, children }: { value: string; reset?: ReactNode; hold?: boolean; children: ReactNode }) => (
  <Section title="Cut about every" tip={RATE_HELP} value={value} reset={reset} hold={hold}>
    {children}
  </Section>
);

/**
 * "Cut every" 2 / 4 / 8 / 16 / 32, with Auto first where a level can follow the one above. `energy`:
 * a kind's or a song's rate, scaled by Energy: the values it can't reach are off, and the reason shows.
 */
export function RateRow({ label = "Cut every", auto, value, onPick, disabled, describedBy, energy, whyBelow }: { label?: string; auto?: boolean; value: RatePick; onPick: (v: RatePick) => void; disabled?: boolean; describedBy?: string; energy?: number; /** the caller says why a choice is off, once for two rows */ whyBelow?: boolean }) {
  const id = useId();
  const reach = energy === undefined ? null : reachable(energy);
  const why = energy === undefined || whyBelow ? null : reachReason(energy);
  const options = [
    ...(auto ? [{ value: null as RatePick, label: "Auto" }] : []),
    ...PART_RATES.map((r) => ({ value: r as RatePick, label: String(r), disabled: !!reach && (r < reach.min || r > reach.max) })),
  ];
  return (
    <>
      <div className="seg-unit">
        <Segmented<RatePick> label={label} options={options} value={value} onChange={onPick} disabled={disabled} describedBy={[describedBy, why && !disabled ? `${id}-reach` : null].filter(Boolean).join(" ") || undefined} />
        <span className="t-label">beats</span>
      </div>
      {why && !disabled && <Why id={`${id}-reach`}>{why}</Why>}
    </>
  );
}

/** "Camera mix": Set mix / Own mix, and the own mix's bar. */
export function MixChoice({
  custom,
  values,
  cams,
  onProject,
  onCustom,
  onCommit,
  disabled,
  describedBy,
  oneCam,
  scope,
  getScope,
  source,
  reset,
  hold,
  asked = (x) => x,
}: {
  /** true / false, or null when the sections differ */
  custom: boolean | null;
  values: Record<string, number>;
  cams: MixCam[];
  onProject: () => void;
  onCustom: () => void;
  onCommit: (v: Record<string, number>) => void;
  disabled?: boolean;
  describedBy?: string;
  oneCam: boolean;
  scope: string;
  getScope: () => string;
  source?: ReactNode;
  /** the row's way back to the level above */
  reset?: ReactNode;
  /** a question about it waits for an answer */
  hold?: boolean;
  /** wraps the controls with their question (cuts/Ask) */
  asked?: (controls: ReactNode) => ReactNode;
}) {
  const uid = useId();
  const one = `${uid}-onecam`;
  return (
    <Section title="Camera mix" value={custom === null ? "Mixed" : custom ? "Own mix" : "Set mix"} reset={reset} hold={hold}>
      {asked(
        <>
          <Segmented<boolean | null>
            label="Camera mix"
            options={[
              { value: false, label: "Set mix", title: "The camera mix of the level above" },
              { value: true, label: "Own mix" },
            ]}
            value={custom}
            onChange={(v) => (v ? onCustom() : onProject())}
            disabled={disabled || oneCam}
            describedBy={oneCam ? one : describedBy}
          />
          {oneCam && <Why id={one}>Needs two cameras with footage.</Why>}
          {custom && cams.length > 0 && <MixEditor label="" idBase={uid} cams={cams} values={values} equal={false} disabled={disabled} describedBy={describedBy} scope={scope} getScope={getScope} onCommit={onCommit} />}
          {source}
        </>,
      )}
    </Section>
  );
}

/**
 * The section types as rows: "Drop  8 beats". Each opens its level. A type with its own setting has the changed dot
 * and a Reset beside its value; the others follow the whole set.
 */
export interface KindRow {
  kind: PartKind;
  name: string;
  value: string;
  own: boolean;
}

export function KindRows({ title, value, rows, onOpen, onReset, disabled }: { title: string; value?: string; rows: KindRow[]; onOpen: (k: PartKind) => void; onReset?: (k: PartKind) => void; disabled?: boolean }) {
  return (
    <Section title={title} value={value}>
      <ul className="row-list" aria-label={title}>
        {rows.map((t) => (
          <li key={t.kind}>
            <Row
              label={t.name}
              aligned
              dot={t.own}
              onClick={() => onOpen(t.kind)}
              action={
                t.own && onReset ? (
                  <IconButton label={`Reset ${t.name}`} title="Same as the whole set again" disabled={disabled} onClick={() => onReset(t.kind)}>
                    <Icon name="reset" />
                  </IconButton>
                ) : undefined
              }
            >
              {t.value}
            </Row>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** A button with its disabled reason as text under it (never only a tooltip). It sits in a `.btn-row`: the reason takes the whole line. */
export function ReasonButton({ label, reason, blockedId, onClick, icon }: { label: string; reason: string | null; blockedId?: string; onClick: () => void; icon?: IconName }) {
  const id = useId();
  return (
    <>
      <Button disabled={!!blockedId || !!reason} aria-describedby={blockedId ?? (reason ? id : undefined)} onClick={onClick}>
        {icon && <Icon name={icon} />}
        {label}
      </Button>
      {reason && !blockedId && <Why id={id}>{reason}</Why>}
    </>
  );
}

/** An engine refusal under the control that sent it. */
export const Refused = ({ reason }: { reason: string | null | undefined }) =>
  reason ? (
    <Note level="warn" role="alert" className="refused">
      {reason}
    </Note>
  ) : null;

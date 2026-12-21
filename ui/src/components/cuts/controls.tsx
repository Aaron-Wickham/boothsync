/** The pieces every level of the Cuts panel shares: Cut every, the source line, Set mix / Own mix, a button with its reason. */
import { Icon, type IconName } from "../../ui/Icon";
import { createContext, useContext, useId, type ReactNode } from "react";
import type { AnalysisData, PartKind } from "../../api/types";
import { reachable, reachReason } from "../../lib/cutsEdit";
import { scopeWords, type LadderScope } from "../../lib/ladder";
import { PART_RATES } from "../../lib/editPanel";
import { Segmented } from "../../ui/Segmented";
import { MixEditor, Why, type MixCam } from "../EditControls";

/** No option matches: a range whose sections differ ("Mixed"). */
export const MIXED = -1;
export type RatePick = number | null;

const RESET = " · ↺ Reset";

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
 * Where a value comes from, said short: "Own setting · ↺ Reset" for a level's own value, "Same as the whole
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
    <p className="muted help source row wrap" title={full}>
      {short && <span aria-hidden="true">{short}</span>}
      <span className="sr-only">{full}</span>
      {custom && onReset && (
        <button type="button" className="btn ghost inline-btn" disabled={disabled} aria-describedby={describedBy} onClick={onReset}>
          ↺ Reset
        </button>
      )}
    </p>
  );
}

/** What the rate means since the pace varies: shots run half to twice it, about it on average. */
export const RATE_HELP = "Shots run ½× to 2× this, about this on average.";

/** The heading over a rate row: "Cut about every" (the setting's name stays "Cut every" for screen readers). */
export const RateTitle = () => (
  <h3 className="side-sub" title={RATE_HELP}>
    Cut about every
  </h3>
);

/**
 * "Cut every" 2 / 4 / 8 / 16 / 32, with Auto first where a level can follow the one above. `energy`:
 * a kind's or a song's rate, scaled by Energy: the values it can't reach are off, and the reason shows.
 */
export function RateRow({ label = "Cut every", auto, value, onPick, disabled, describedBy, energy }: { label?: string; auto?: boolean; value: RatePick; onPick: (v: RatePick) => void; disabled?: boolean; describedBy?: string; energy?: number }) {
  const id = useId();
  const reach = energy === undefined ? null : reachable(energy);
  const why = energy === undefined ? null : reachReason(energy);
  const options = [
    ...(auto ? [{ value: null as RatePick, label: "Auto" }] : []),
    ...PART_RATES.map((r) => ({ value: r as RatePick, label: String(r), disabled: !!reach && (r < reach.min || r > reach.max) })),
  ];
  return (
    <div className="stack-tight">
      <div className="row wrap">
        <Segmented<RatePick> label={label} options={options} value={value} onChange={onPick} disabled={disabled} describedBy={[describedBy, why && !disabled ? `${id}-reach` : null].filter(Boolean).join(" ") || undefined} />
        <span className="muted">beats</span>
      </div>
      {why && !disabled && <Why id={`${id}-reach`}>{why}</Why>}
    </div>
  );
}

/** "Cameras": Set mix / Own mix, and the own mix's bar. */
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
}) {
  const uid = useId();
  const one = `${uid}-onecam`;
  return (
    <div className="stack-tight">
      <div className="row">
        <span className="muted term">Cameras</span>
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
      </div>
      {oneCam && <Why id={one}>Needs two cameras with footage.</Why>}
      {custom && cams.length > 0 && <MixEditor label="" idBase={uid} cams={cams} values={values} equal={false} disabled={disabled} describedBy={describedBy} scope={scope} getScope={getScope} onCommit={onCommit} />}
      {source}
    </div>
  );
}

/**
 * The section types as small tiles, two across: "Drop  8". Each opens its level; its name for screen readers
 * is the full line ("All drops · every 8 beats · custom"). A type with its own setting has an accent edge.
 */
/**
 * "Cut every" as rows, one per section type: a row on Auto reads plainly ("16 · Auto"); a row with its own setting
 * gets the accent dot and a reset button beside it. The row opens that section type's level.
 */
export function KindTiles({ id, title, tiles, onOpen, onReset, disabled }: { id: string; title: string; tiles: { kind: PartKind; name: string; value: string; label: string; own: boolean }[]; onOpen: (k: PartKind) => void; onReset?: (k: PartKind) => void; disabled?: boolean }) {
  return (
    <div className="stack-tight kind-rows-block">
      <h3 className="side-sub" id={id}>
        {title}
      </h3>
      <ul className="kind-rows" aria-labelledby={id}>
        {tiles.map((t) => (
          <li key={t.kind} className={t.own ? "kind-row own" : "kind-row"}>
            <button type="button" className="kind-tile" aria-label={t.label} title={t.label} onClick={() => onOpen(t.kind)}>
              <span className="kind-tile-name">
                {t.name}
                {t.own && <span className="custom-dot" aria-hidden="true" />}
              </span>
              <span className="kind-tile-value mono">{t.own ? t.value : `${t.value} · Auto`}</span>
              <Icon name="next" size={14} className="kind-tile-go" />
            </button>
            {t.own && onReset && (
              <button type="button" className="btn ghost icon-btn kind-reset" aria-label={`Reset ${t.name} to Auto`} title="Back to Auto" disabled={disabled} onClick={() => onReset(t.kind)}>
                <Icon name="reset" size={14} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A button with its disabled reason as text beside it (never only a tooltip). */
export function ReasonButton({ label, reason, blockedId, onClick, quiet, icon }: { label: string; reason: string | null; blockedId?: string; onClick: () => void; quiet?: boolean; icon?: IconName }) {
  const id = useId();
  return (
    <div className="stack-tight">
      <button type="button" className={quiet ? "btn ghost" : "btn"} disabled={!!blockedId || !!reason} aria-describedby={blockedId ?? (reason ? id : undefined)} onClick={onClick}>
        {icon && <Icon name={icon} />}
        {label}
      </button>
      {reason && !blockedId && <Why id={id}>{reason}</Why>}
    </div>
  );
}

/** An engine refusal under the control that sent it. */
export const Refused = ({ reason }: { reason: string | null | undefined }) =>
  reason ? (
    <p className="reason refused" role="alert">
      <span className="wi warn" aria-hidden="true">
        ▲
      </span>
      <span>{reason}</span>
    </p>
  ) : null;

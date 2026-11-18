/** The pieces every level of the Cuts panel shares: Cut every, the source line, Project mix / Custom, a button with its reason. */
import { createContext, useContext, useId, type ReactNode } from "react";
import type { AnalysisData } from "../../api/types";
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

/** "Cut every 8 beats · from all drops"; a custom value's line ends in a real ↺ Reset button. */
export function Source({ text: raw, note, onReset, disabled, describedBy }: { text: string; note?: string; onReset?: () => void; disabled?: boolean; describedBy?: string }) {
  const { scope, data } = useContext(LadderScopeContext);
  const text = scopeWords(raw, scope, data);
  const custom = text.endsWith(RESET);
  const body = custom ? text.slice(0, -RESET.length) : text;
  return (
    <p className="muted help source row wrap">
      <span>{note ? `${body} · ${note}` : body}</span>
      {custom && onReset && (
        <button type="button" className="btn ghost inline-btn" disabled={disabled} aria-describedby={describedBy} onClick={onReset}>
          ↺ Reset
        </button>
      )}
    </p>
  );
}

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

/** "Camera mix": Project mix / Custom, and the custom mix's rows. */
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
      <h3 className="side-sub">Camera mix</h3>
      <Segmented<boolean | null>
        label="Camera mix"
        options={[
          { value: false, label: "Project mix" },
          { value: true, label: "Custom" },
        ]}
        value={custom}
        onChange={(v) => (v ? onCustom() : onProject())}
        disabled={disabled || oneCam}
        describedBy={oneCam ? one : describedBy}
      />
      {oneCam && <Why id={one}>Needs two cameras with footage.</Why>}
      {source}
      {custom && cams.length > 0 && <MixEditor idBase={uid} cams={cams} values={values} equal={false} disabled={disabled} describedBy={describedBy} scope={scope} getScope={getScope} onCommit={onCommit} />}
    </div>
  );
}

/** A button with its disabled reason as text beside it (never only a tooltip). */
export function ReasonButton({ label, reason, blockedId, onClick }: { label: string; reason: string | null; blockedId?: string; onClick: () => void }) {
  const id = useId();
  return (
    <div className="stack-tight">
      <button type="button" className="btn" disabled={!!blockedId || !!reason} aria-describedby={blockedId ?? (reason ? id : undefined)} onClick={onClick}>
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

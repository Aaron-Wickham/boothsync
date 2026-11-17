/**
 * Effect controls (Phase 2c UX spec): the Effects section of the edit panel, and "Effects here" in the part
 * inspector. A switch commits on click; a slider on release, ↵, blur or 400 ms after the last arrow key
 * (2b Ruling 12). Neither regenerates the cut: the engine places the effects again and the lane only
 * gains or loses marks.
 */
import { memo, useEffect, useId, useRef, useState } from "react";
import type { EditView, EffectiveDrop, EffectKind, EffectSetting, EffectSettings, PartKind } from "../api/types";
import { FX_NAME, FX_ORDER, FX_WHERE, fxSummary, noFlashReason, partKinds, partFxAt, settingFor } from "../lib/effectsPanel";
import type { EditActions } from "../lib/useEditActions";
import type { SaveDefaults } from "../lib/useSaveDefaults";
import { useFxPreview } from "../lib/useProgramEffects";
import { Segmented, Why } from "./EditControls";

const COMMIT_MS = 400;
const MOTION_HELP = "Bigger on drops, gentler in calm parts.";

/** `.switch`: a role="switch" button with its visible label inside (the whole row is the hit area). */
export function Switch({ label, checked, onChange, disabled, describedBy }: { label: string; checked: boolean; onChange: () => void; disabled?: boolean; describedBy?: string }) {
  return (
    <button type="button" role="switch" className="switch" aria-checked={checked} disabled={disabled} aria-describedby={describedBy} onClick={onChange}>
      <span className="switch-track" aria-hidden="true">
        <span className="switch-knob" />
      </span>
      <span className="switch-label">{label}</span>
    </button>
  );
}

interface SliderProps {
  name: string;
  setting: EffectSetting;
  disabled?: boolean;
  describedBy?: string;
  onCommit: (intensity: number) => void;
  scope: string;
  getScope: () => string;
}

/** Strength 0–100, step 5. Off: stays visible and disabled; the saved strength is kept for when it is switched back on. */
function FxSlider({ name, setting, disabled, describedBy, onCommit, scope, getScope }: SliderProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const timer = useRef(0);
  const down = useRef(false);
  const live = useRef({ setting, onCommit, getScope });
  live.current = { setting, onCommit, getScope };

  const commit = () => {
    window.clearTimeout(timer.current);
    const v = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (v !== null && v !== live.current.setting.intensity) live.current.onCommit(v);
  };
  // a pending arrow-key change is not lost when the section goes away; never into another project
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const v = draftRef.current;
      if (v !== null && live.current.getScope() === scope && v !== live.current.setting.intensity) live.current.onCommit(v);
    },
    [scope],
  );
  const press = () => {
    down.current = true;
    window.clearTimeout(timer.current);
    const up = () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      down.current = false;
      commit();
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const v = draft ?? setting.intensity;
  return (
    <>
      <input
        type="range"
        className="fx-slider"
        min={0}
        max={100}
        step={5}
        value={v}
        disabled={disabled || !setting.on}
        aria-label={`${name} strength`}
        aria-valuetext={`${v} percent${setting.on ? "" : ", off"}`}
        aria-describedby={describedBy}
        onPointerDown={press}
        onChange={(e) => {
          const n = Number(e.target.value);
          draftRef.current = n;
          setDraft(n);
          window.clearTimeout(timer.current);
          if (!down.current) timer.current = window.setTimeout(commit, COMMIT_MS); // keys: 400 ms after the last one
        }}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />
      <span className="mono fx-value" aria-hidden="true">
        {v}
      </span>
    </>
  );
}

interface RowProps {
  kind: EffectKind;
  setting: EffectSetting;
  onChange: (change: Partial<EffectSetting>) => void;
  actions: EditActions;
  disabled: boolean;
  describedBy?: string;
  /** the where line, " · {n}" included (edit panel only) */
  where?: string;
  /** one line: switch, name, slider, value (part inspector) */
  compact?: boolean;
}

function FxRow({ kind, setting, onChange, actions, disabled, describedBy, where, compact }: RowProps) {
  const whereId = useId();
  const name = FX_NAME[kind];
  return (
    <li className={`fx-row${compact ? " compact" : ""}${setting.on ? "" : " off"}`} data-testid={`fx-${kind}`}>
      <div className="fx-line">
        <Switch label={name} checked={setting.on} disabled={disabled} describedBy={disabled ? describedBy : undefined} onChange={() => onChange({ on: !setting.on })} />
        {where && (
          <span id={whereId} className="fx-where muted">
            {where}
          </span>
        )}
      </div>
      <div className="fx-line">
        <FxSlider
          name={name}
          setting={setting}
          disabled={disabled}
          describedBy={where ? whereId : disabled ? describedBy : undefined}
          onCommit={(intensity) => onChange({ intensity })}
          scope={actions.projectId()}
          getScope={actions.projectId}
        />
      </div>
      {where && kind === "motion" && <p className="muted help">{MOTION_HELP}</p>}
    </li>
  );
}

// ---- the edit panel's Effects section ----

interface SectionProps {
  view: EditView;
  actions: EditActions;
  defaults: SaveDefaults;
  /** visible drops in the song map; null while the analysis isn't there */
  drops: number | null;
  /** the id of the visible text saying why edit controls are disabled (blocked / engine lost) */
  blockedId?: string;
  /** the engine can't be reached: "Use these settings for new projects" waits too */
  engineDown: boolean;
}

function PreviewSwitch({ actions }: { actions: EditActions }) {
  const fx = useFxPreview();
  const helpId = useId();
  return (
    <div className="stack-tight">
      <div className="row">
        <span className="grow">
          <Switch
            label="Show in preview"
            checked={fx.on}
            describedBy={fx.on ? undefined : helpId}
            onChange={() => {
              fx.toggle();
              actions.say(fx.on ? "Effects in preview off." : "Effects in preview on.");
            }}
          />
        </span>
        <span className="mono muted fx-key" aria-hidden="true">
          ⇧E
        </span>
      </div>
      {!fx.on && (
        <p id={helpId} className="muted help">
          {fx.reason === "reduced-motion" ? "Off because your Mac is set to reduce motion. Effects are still in the edit." : "Effects are in the edit but not shown here."}
        </p>
      )}
    </div>
  );
}

const Info = ({ children }: { children: string }) => (
  <p className="reason info">
    <span className="wi info" aria-hidden="true">
      ⓘ
    </span>
    <span className="sr-only">Note: </span>
    <span>{children}</span>
  </p>
);

function EffectsSectionImpl({ view, actions: a, defaults, drops, blockedId, engineDown }: SectionProps) {
  const uid = useId();
  const hasEdit = !!view.edit;
  const stale = view.status === "stale" && hasEdit;
  const disabled = !hasEdit || !!a.blocked;
  const noEdit = `${uid}-noedit`;
  const reasonId = !hasEdit ? noEdit : blockedId;
  const fx = view.effects;
  const state = a.fxSave ? (a.busy ?? (a.saveFail ? null : a.changed ? "Saved" : "")) : "";
  return (
    <div className="stack-tight fx-section" data-testid="effects">
      <div className="mix-head">
        <h3 className="side-sub grow">Effects</h3>
        <span className="save-state muted" data-testid="fx-save">
          {state ?? (
            <>
              <span className="danger-text">Not saved. </span>
              <button type="button" className="btn ghost inline-btn danger-text" onClick={a.retrySave}>
                Retry
              </button>
            </>
          )}
        </span>
      </div>
      <PreviewSwitch actions={a} />
      {!hasEdit && <Why id={noEdit}>Generate an edit to use effects.</Why>}
      {hasEdit && drops === 0 && <Info>No drops in the song map yet, so Flash has nowhere to go. Mark a drop with D.</Info>}
      {stale && <Info>Effects already follow the song map. Cuts update when you click Update edit.</Info>}
      <ul className="fx-rows">
        {FX_ORDER.map((k) => (
          <FxRow
            key={k}
            kind={k}
            setting={fx[k]}
            actions={a}
            disabled={disabled}
            describedBy={reasonId}
            where={FX_WHERE[k]}
            onChange={(c) => a.setEffect(k, c)}
          />
        ))}
      </ul>
      <div className="stack-tight">
        <button type="button" className="btn ghost" disabled={engineDown || defaults.state === "saving"} aria-describedby={`${uid}-defaults`} onClick={defaults.save}>
          Use these settings for new projects
        </button>
        <p id={`${uid}-defaults`} className="muted help">
          {defaults.state === "saved" ? "Saved for new projects." : "Saves Energy and effects. The camera mix stays with this project."}
        </p>
        {defaults.state === "failed" && (
          <p className="save-state danger-text">
            Not saved.{" "}
            <button type="button" className="btn ghost inline-btn danger-text" onClick={defaults.save}>
              Retry
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
export const EffectsSection = memo(EffectsSectionImpl);

// ---- the part inspector's "Effects here" ----

interface PartProps {
  part: { start: number; end: number; kind: PartKind };
  view: EditView;
  drops: EffectiveDrop[];
  actions: EditActions;
}

function PartEffectsImpl({ part, view, drops, actions: a }: PartProps) {
  const uid = useId();
  const head = <h3 className="side-sub">Effects here</h3>;
  if (!view.edit)
    return (
      <div className="stack-tight part-fx">
        {head}
        <p className="muted">Generate an edit to use effects.</p>
      </div>
    );
  // Motion is for every part; Flash only for a drop part whose drop is timed and on a downbeat
  const flashReason = part.kind === "drop" ? noFlashReason(part, drops) : null;
  const kinds = partKinds(part.kind).filter((k) => k !== "flash" || !flashReason);
  const fx: EffectSettings = view.effects;
  const override = partFxAt(fx.parts, part);
  const blocked = a.blocked;
  // the shown kinds at their current setting, on top of whatever the override already holds (a saved flash on a drop that is now untimed stays)
  const merged = (): Partial<Record<EffectKind, EffectSetting>> => ({
    ...override?.effects,
    ...Object.fromEntries(kinds.map((k) => [k, { ...settingFor(fx, k, override) }])),
  });
  return (
    <div className="stack-tight part-fx" data-testid="part-fx">
      {head}
      {blocked && <Why id={`${uid}-blocked`}>{blocked}</Why>}
      <Segmented<boolean>
        label="Effects here"
        options={[
          { value: false, label: "Project" },
          { value: true, label: "Custom" },
        ]}
        value={!!override}
        onChange={(custom) => {
          if (custom === !!override) return;
          a.setPartFx(part, custom ? merged() : null);
        }}
        disabled={!!blocked}
        describedBy={blocked ? `${uid}-blocked` : undefined}
      />
      {override ? (
        <ul className="fx-rows">
          {kinds.map((k) => (
            <FxRow
              key={k}
              kind={k}
              compact
              setting={settingFor(fx, k, override)}
              actions={a}
              disabled={!!blocked}
              describedBy={blocked ? `${uid}-blocked` : undefined}
              onChange={(c) => {
                const cur = merged();
                a.setPartFx(part, { ...cur, [k]: { ...cur[k]!, ...c } });
              }}
            />
          ))}
        </ul>
      ) : (
        <p className="muted">{fxSummary(fx, kinds)}</p>
      )}
      {flashReason && <p className="muted">{flashReason}</p>}
    </div>
  );
}
export const PartEffects = memo(PartEffectsImpl);

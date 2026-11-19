/**
 * The pieces every level of the Motion panel shares: Motion on/off with its strength, the zoom line,
 * and the whole set's Show in preview switch. A switch commits on click; the strength on release, ↵,
 * blur or 400 ms after the last arrow key (2b Ruling 12). Neither regenerates the cut: the engine places
 * Motion again.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { EffectSetting } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { useFxPreview } from "../../lib/useProgramEffects";
import { Switch } from "../../ui/Switch";

const COMMIT_MS = 400;

interface SliderProps {
  name: string;
  setting: EffectSetting;
  disabled?: boolean;
  describedBy?: string;
  onCommit: (intensity: number) => void;
  /** a pending key change sent after the slider went (its level changed); defaults to onCommit */
  onFlush?: (intensity: number) => void;
  /** the project the slider was drawn for: a pending key change is never sent into another one */
  scope: string;
  getScope: () => string;
}

/**
 * Strength 0–100, step 5. Off: stays visible and disabled; the strength is kept for when it is switched
 * back on. A stored strength that isn't a multiple of 5 (a section type keeps its factored 43) moves in
 * steps of 1, so the thumb and the number always agree.
 */
export function StrengthSlider({ name, setting, disabled, describedBy, onCommit, onFlush, scope, getScope }: SliderProps) {
  const [draft, setDraft] = useState<number | null>(null);
  const draftRef = useRef<number | null>(null);
  const timer = useRef(0);
  const down = useRef(false);
  const live = useRef({ setting, onCommit, onFlush, getScope });
  live.current = { setting, onCommit, onFlush, getScope };

  const commit = () => {
    window.clearTimeout(timer.current);
    const v = draftRef.current;
    draftRef.current = null;
    setDraft(null);
    if (v !== null && v !== live.current.setting.intensity) live.current.onCommit(v);
  };
  // a pending arrow-key change is not lost when the level goes away; never into another project
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      const v = draftRef.current;
      if (v !== null && live.current.getScope() === scope && v !== live.current.setting.intensity) (live.current.onFlush ?? live.current.onCommit)(v);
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
        step={setting.intensity % 5 === 0 ? 5 : 1}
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

/** Motion on/off and its strength, the zoom line under them, then the source line (`children`). */
export function MotionControl({
  label = "Motion",
  setting,
  zoom,
  onChange,
  onFlush,
  disabled,
  describedBy,
  actions,
  children,
}: {
  /** the switch's name: "Motion", or "Motion on this cut" */
  label?: string;
  setting: EffectSetting;
  /** "Zoom in up to 6% on drops", "Zoom in 4%", "Motion off", "Mixed" */
  zoom: string;
  onChange: (next: EffectSetting) => void;
  /** a pending key change sent after its level went (see StrengthSlider); defaults to onChange */
  onFlush?: (next: EffectSetting) => void;
  disabled: boolean;
  describedBy?: string;
  actions: EditActions;
  children?: ReactNode;
}) {
  const zoomId = useId();
  return (
    <div className="stack-tight">
      <div className={`fx-row${setting.on ? "" : " off"}`} data-testid="fx-motion">
        <div className="fx-line">
          <Switch label={label} checked={setting.on} disabled={disabled} describedBy={disabled ? describedBy : undefined} onChange={() => onChange({ ...setting, on: !setting.on })} />
        </div>
        <div className="fx-line">
          <StrengthSlider
            name="Motion"
            setting={setting}
            disabled={disabled}
            describedBy={disabled ? describedBy : zoomId}
            onCommit={(intensity) => onChange({ ...setting, intensity })}
            onFlush={onFlush && ((intensity) => onFlush({ ...setting, intensity }))}
            scope={actions.projectId()}
            getScope={actions.projectId}
          />
        </div>
      </div>
      <p id={zoomId} className="muted help motion-zoom">
        {zoom}
      </p>
      {children}
    </div>
  );
}

/** "Show in preview" (⇧E): a view switch, not a project change (nothing is sent, nothing to undo). */
export function PreviewSwitch({ actions }: { actions: EditActions }) {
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
      {!fx.on && fx.reason === "reduced-motion" && (
        <p id={helpId} className="muted help">
          {fx.reason === "reduced-motion" ? "Off because your Mac is set to reduce motion. Effects are still in the edit." : "Effects are in the edit but not shown here."}
        </p>
      )}
    </div>
  );
}

export const Info = ({ children }: { children: string }) => (
  <p className="reason info">
    <span className="wi info" aria-hidden="true">
      ⓘ
    </span>
    <span className="sr-only">Note: </span>
    <span>{children}</span>
  </p>
);

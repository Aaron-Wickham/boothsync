/**
 * The pieces every level of the Motion panel shares: Motion as Off / Low / Medium / High, the zoom line,
 * and the Show in preview switch. A preset commits on click. It never regenerates the cut: the engine places
 * Motion again.
 */
import { useId, type ReactNode } from "react";
import type { EffectSetting } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { useFxPreview } from "../../lib/useProgramEffects";
import { motionChoice, motionPick } from "../../lib/motionPresets";
import { Section } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";

/** The zoom in plain words; the figure behind it (lib/ladder's line) is the tooltip. */
export function zoomWords(zoom: string): string {
  if (/on drops$/.test(zoom)) return "Bigger zooms on drops";
  const pct = zoom.match(/(under 1%|\d+%)/)?.[1];
  if (!pct) return zoom;
  if (/^Zoom in/.test(zoom)) return `Zooms in slowly, ${pct}`;
  if (/^Zoom out/.test(zoom)) return `Zooms out slowly, ${pct}`;
  return `Slow zooms, up to ${pct}`;
}

/** Motion as Off / Low / Medium / High (a strength that is none of them shows as its own option), the zoom line under it, then the source line (`children`). */
export function MotionControl({
  label = "Motion",
  setting,
  zoom,
  onChange,
  disabled,
  describedBy,
  inherited,
  children,
}: {
  /** the row's name: "Motion", or "Motion on this cut" */
  label?: string;
  setting: EffectSetting;
  /** "Zoom in up to 6% on drops", "Zoom in 4%", "Motion off", "Mixed" */
  zoom: string;
  onChange: (next: EffectSetting) => void;
  /** kept for callers that flushed a pending slider change; presets commit on click */
  onFlush?: (next: EffectSetting) => void;
  disabled: boolean;
  describedBy?: string;
  actions?: EditActions;
  /** the preset shown is followed from a level above, not set here: marked quietly, not filled */
  inherited?: boolean;
  children?: ReactNode;
}) {
  const zoomId = useId();
  const mixed = zoom === "Mixed";
  const mc = motionChoice(setting);
  return (
    <Section title="Strength">
      <div data-testid="fx-motion">
        <Segmented
          label={label}
          options={mc.options}
          value={mixed ? -1 : mc.value}
          onChange={(v) => onChange(motionPick(setting, v))}
          disabled={disabled}
          describedBy={disabled ? describedBy : zoomId}
          inherited={inherited && !mixed}
        />
      </div>
      <p id={zoomId} className="t-caption" title={zoom}>
        {zoomWords(zoom)}
      </p>
      {children}
    </Section>
  );
}

/** Show in preview (⇧E): a view switch, not a project change (nothing is sent, nothing to undo). */
export function PreviewSwitch({ actions }: { actions: EditActions }) {
  const fx = useFxPreview();
  const why = !fx.on && fx.reason === "reduced-motion" ? "Off because your Mac is set to reduce motion" : null;
  return (
    <div className="switch-item">
      <Switch
        label="Show in preview"
        title="Shift E"
        checked={fx.on}
        onChange={() => {
          fx.toggle();
          actions.say(fx.on ? "Effects in preview off." : "Effects in preview on.");
        }}
      />
      {why && <p className="t-caption">{why}</p>}
    </div>
  );
}

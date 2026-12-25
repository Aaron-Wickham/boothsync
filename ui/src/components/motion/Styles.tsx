/**
 * The Motion panel's "Style" group (whole set or whole clip): how Motion moves beyond a straight zoom.
 * Four switches and "Into the drop" as Off / Flash / Whip. The cut is untouched (the engine places Motion
 * again); each change is one undo step.
 */
import { useId } from "react";
import type { DropIn, EffectSettings, EffectSettingsPatch } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { Segmented } from "../../ui/Segmented";
import { Row } from "../../ui/Row";
import { Section } from "../../ui/Section";
import { Switch } from "../../ui/Switch";

interface SwitchSpec {
  key: "aim_at_dj" | "pan_wides" | "snap_on_drop" | "beat_pulse";
  label: string;
  /** one short line under it; none when the name says it */
  help: string | null;
  fallback: boolean;
}

export const MOTION_SWITCHES: SwitchSpec[] = [
  { key: "aim_at_dj", label: "Aim at the DJ", help: "Zooms toward where the DJ stands.", fallback: true },
  { key: "pan_wides", label: "Slow pans on wide shots", help: null, fallback: true },
  { key: "snap_on_drop", label: "Snap zoom on the drop", help: null, fallback: false },
  { key: "beat_pulse", label: "Beat pulse on drops", help: "A small push on every beat.", fallback: false },
];

export const DROP_IN_OPTIONS: { value: DropIn; label: string; title: string }[] = [
  { value: "off", label: "Off", title: "A plain cut" },
  { value: "flash", label: "Flash", title: "A quick white flash" },
  { value: "whip", label: "Whip", title: "A fast swing into the drop's cut" },
];

export function MotionStyle({ fx, actions: a, disabled, describedBy }: { fx: EffectSettings; actions: EditActions; disabled: boolean; describedBy?: string }) {
  const uid = useId();
  const dropIn: DropIn = fx.drop_in ?? "off";
  return (
    <Section title="Style">
      {MOTION_SWITCHES.map((w) => {
        const on = fx[w.key] ?? w.fallback;
        const helpId = `${uid}-${w.key}`;
        return (
          <div key={w.key} className="switch-item">
            <Switch
              label={w.label}
              checked={on}
              disabled={disabled}
              describedBy={disabled ? describedBy : w.help ? helpId : undefined}
              onChange={() => {
                const patch: EffectSettingsPatch = { [w.key]: !on };
                a.setMotionStyle(patch, `${w.label} ${on ? "off" : "on"}.`, `${w.label} ${on ? "off" : "on"}`);
              }}
            />
            {w.help && (
              <p className="t-caption" id={helpId}>
                {w.help}
              </p>
            )}
          </div>
        );
      })}
      <Row label="Into the drop" aligned>
        <Segmented<DropIn>
          label="Into the drop"
          options={DROP_IN_OPTIONS}
          value={dropIn}
          onChange={(v) => v !== dropIn && a.setMotionStyle({ drop_in: v }, `Into the drop: ${v}.`, "Change into the drop")}
          disabled={disabled}
          describedBy={disabled ? describedBy : undefined}
        />
      </Row>
    </Section>
  );
}

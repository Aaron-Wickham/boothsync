/**
 * The Cuts panel's "Style" group (whole set or whole clip): how the cut is made beyond its pace and mix.
 * Four switches. Each change makes the cut again (locked cuts stay) and is one undo step. One short help line only where the name doesn't say it.
 */
import { useId } from "react";
import type { EditSettings } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { Section } from "../../ui/Section";
import { Switch } from "../../ui/Switch";

interface SwitchSpec {
  key: "hero_drops" | "strobe" | "pace_from_energy" | "role_rules";
  label: string;
  /** one short line under it; none when the name says it */
  help: string | null;
  /** its value when the engine doesn't send one (an older engine) */
  fallback: boolean;
}

export const STYLE_SWITCHES: SwitchSpec[] = [
  { key: "hero_drops", label: "Hero camera on drops", help: "Each drop opens on the DJ.", fallback: true },
  { key: "strobe", label: "Strobe into drops", help: "Flips cameras every beat of the last bar.", fallback: false },
  { key: "pace_from_energy", label: "Pace follows the music", help: null, fallback: true },
  { key: "role_rules", label: "Camera rules", help: "Crowd only when it moves; wides between.", fallback: true },
];

export function CutStyle({ settings: s, actions: a, disabled, describedBy }: { settings: EditSettings; actions: EditActions; disabled: boolean; describedBy?: string }) {
  const uid = useId();
  return (
    <Section title="Style">
      {STYLE_SWITCHES.map((w) => {
        const on = s[w.key] ?? w.fallback;
        const helpId = `${uid}-${w.key}`;
        return (
          <div key={w.key} className="switch-item">
            <Switch
              label={w.label}
              checked={on}
              disabled={disabled}
              describedBy={disabled ? describedBy : w.help ? helpId : undefined}
              onChange={() => a.setCutFeature({ [w.key]: !on }, `${w.label} ${on ? "off" : "on"}.`, `${w.label} ${on ? "off" : "on"}`)}
            />
            {w.help && (
              <p className="t-caption" id={helpId}>
                {w.help}
              </p>
            )}
          </div>
        );
      })}
    </Section>
  );
}

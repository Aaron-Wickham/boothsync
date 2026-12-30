/**
 * The Cuts panel's "Style" group (whole set or whole clip): how the cut is made beyond its pace and mix.
 * Four switches. Each change makes the cut again (locked cuts stay) and is one undo step. One short help line only where the name doesn't say it.
 */
import { useId } from "react";
import type { EditSettings, ShotPlan } from "../../api/types";
import { planOf } from "../../lib/editPanel";
import type { EditActions } from "../../lib/useEditActions";
import { Section } from "../../ui/Section";
import { Switch } from "../../ui/Switch";

interface SwitchSpec {
  key: "hero_drops" | "strobe" | "pace_from_energy" | "role_rules";
  label: string;
  /** one short line under it; none when the name says it */
  help: string | null;
}

/** What "Hero camera on drops" does under each Favor choice (engine generate.drop_favourites): the crowd one and the even one don't go to the DJ. */
export const HERO_HELP: Record<ShotPlan, string> = {
  club: "Each drop opens on the DJ.",
  dj: "Each drop opens on the DJ.",
  crowd: "Drops open on the crowd or a wide.",
  even: "Drops take turns between cameras.",
};

export const STYLE_SWITCHES: SwitchSpec[] = [
  { key: "hero_drops", label: "Hero camera on drops", help: HERO_HELP.club },
  { key: "strobe", label: "Strobe into drops", help: "Flips cameras every beat of the last bar." },
  { key: "pace_from_energy", label: "Pace follows the music", help: null },
  { key: "role_rules", label: "Camera rules", help: "Crowd only when it moves; wides between." },
];

export function CutStyle({ settings: s, actions: a, disabled, describedBy }: { settings: EditSettings; actions: EditActions; disabled: boolean; describedBy?: string }) {
  const uid = useId();
  const onN = STYLE_SWITCHES.filter((w) => s[w.key]).length;
  return (
    <Section title="Style" value={onN ? `${onN} on` : "Off"}>
      {STYLE_SWITCHES.map((w) => {
        const on = !!s[w.key];
        const helpId = `${uid}-${w.key}`;
        const help = w.key === "hero_drops" ? HERO_HELP[planOf(s)] : w.help;
        return (
          <div key={w.key} className="switch-item">
            <Switch
              label={w.label}
              checked={on}
              disabled={disabled}
              describedBy={disabled ? describedBy : help ? helpId : undefined}
              onChange={() => a.setCutFeature({ [w.key]: !on }, `${w.label} ${on ? "off" : "on"}.`, `${w.label} ${on ? "off" : "on"}`)}
            />
            {help && (
              <p className="t-caption" id={helpId}>
                {help}
              </p>
            )}
          </div>
        );
      })}
    </Section>
  );
}

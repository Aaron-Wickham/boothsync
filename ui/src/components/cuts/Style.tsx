/**
 * The Cuts panel's "Style" group (whole set or whole clip): how the cut is made beyond its pace and mix.
 * Punch-ins as Auto / Off / Some / Lots, then four switches. Each change makes the cut again (locked cuts
 * stay) and is one undo step. One short help line only where the name doesn't say it.
 */
import { useId } from "react";
import type { EditSettings, EditSettingsPatch, PunchIns } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";
import "../../styles/cutfeatures.css";

type Pick = PunchIns | null;

export const PUNCH_OPTIONS: { value: Pick; label: string; title: string }[] = [
  { value: null, label: "Auto", title: "Some with one or two cameras, else off" },
  { value: "off", label: "Off", title: "Never" },
  { value: "some", label: "Some", title: "Now and then" },
  { value: "lots", label: "Lots", title: "Often" },
];

const PUNCH_WORD: Record<string, string> = { auto: "auto", off: "off", some: "some", lots: "lots" };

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
  const punch: Pick = s.punch_ins ?? null;
  return (
    <section className="stack-tight style-group" aria-labelledby={`${uid}-title`}>
      <h3 className="side-sub" id={`${uid}-title`}>
        Style
      </h3>
      <div className="stack-tight style-item">
        <div className="row">
          <span className="muted term">Punch-ins</span>
          <Segmented<Pick>
            label="Punch-ins"
            size="sm"
            options={PUNCH_OPTIONS}
            value={punch}
            onChange={(v) => {
              if (v === punch) return;
              const patch: EditSettingsPatch = { punch_ins: v };
              a.setCutFeature(patch, `Punch-ins: ${PUNCH_WORD[v ?? "auto"]}.`, "Change punch-ins");
            }}
            disabled={disabled}
            describedBy={disabled ? describedBy : `${uid}-punch`}
          />
        </div>
        <p className="muted style-help" id={`${uid}-punch`}>
          Tighter crop, same camera.
        </p>
      </div>
      {STYLE_SWITCHES.map((w) => {
        const on = s[w.key] ?? w.fallback;
        const helpId = `${uid}-${w.key}`;
        return (
          <div key={w.key} className="stack-tight style-item">
            <Switch
              label={w.label}
              checked={on}
              disabled={disabled}
              describedBy={disabled ? describedBy : w.help ? helpId : undefined}
              onChange={() => a.setCutFeature({ [w.key]: !on }, `${w.label} ${on ? "off" : "on"}.`, `${w.label} ${on ? "off" : "on"}`)}
            />
            {w.help && (
              <p className="muted style-help" id={helpId}>
                {w.help}
              </p>
            )}
          </div>
        );
      })}
    </section>
  );
}

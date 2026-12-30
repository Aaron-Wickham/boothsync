/**
 * The crowd's level under the music (Export step and clip panel): Off · Low · Medium · High. A level saved before
 * the presets were all there is (a "custom" dB) shows as its own option, "Custom", checked, until another is picked.
 */
import type { CrowdLevel } from "../api/types";
import { Segmented, type RadioOption } from "../ui/Segmented";

export const CROWD_MIN_DB = -30;
export const CROWD_MAX_DB = 0;
const PRESET_DB: Record<"low" | "medium" | "high", number> = { low: -18, medium: -12, high: -6 };

export const CROWD_OPTIONS: RadioOption<CrowdLevel>[] = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** The level in a word, for its row. */
export const crowdWord = (level: CrowdLevel) => CROWD_OPTIONS.find((o) => o.value === level)?.label ?? "Custom";

/** The level's dB under the music (custom: the slider's), null when off. */
export function crowdDb(level: CrowdLevel, customDb: number): number | null {
  if (level === "off") return null;
  return level === "custom" ? customDb : PRESET_DB[level];
}

const under = (db: number) => (db === 0 ? "as loud as the music" : `${-db} dB under the music`);

/** What the level means, beside Hear the crowd. */
export function crowdNote(level: CrowdLevel, customDb: number): string {
  const db = crowdDb(level, customDb);
  if (db === null) return "Only your music, no crowd.";
  return `${level === "custom" ? "Custom · " : ""}${under(db)[0].toUpperCase()}${under(db).slice(1)}.`;
}

export function CrowdLevelControl({ label, level, customDb, onChange, disabled, describedBy }: {
  label: string;
  level: CrowdLevel;
  customDb: number;
  onChange: (level: CrowdLevel, customDb?: number) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const options: RadioOption<CrowdLevel>[] =
    level === "custom" ? [...CROWD_OPTIONS, { value: "custom", label: "Custom", title: `${under(customDb)}, saved earlier` }] : CROWD_OPTIONS;
  return <Segmented<CrowdLevel> label={label} options={options} value={level} onChange={(v) => v !== "custom" && onChange(v)} disabled={disabled} describedBy={describedBy} />;
}

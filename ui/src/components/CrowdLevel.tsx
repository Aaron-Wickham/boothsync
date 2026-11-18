/**
 * The crowd's level under the master (Export step and clip panel): Off · Low · Medium · High presets, and a
 * slider for any level from 30 dB under the master up to level with it. Moving the slider makes it "Custom";
 * picking a preset moves the slider there. The slider sends its value once it rests (350 ms).
 */
import { useEffect, useRef, useState } from "react";
import type { CrowdLevel } from "../api/types";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Slider } from "../ui/Slider";

export const CROWD_MIN_DB = -30;
export const CROWD_MAX_DB = 0;
const PRESET_DB: Record<"low" | "medium" | "high", number> = { low: -18, medium: -12, high: -6 };
const SETTLE_MS = 350;

export const CROWD_OPTIONS: RadioOption<CrowdLevel>[] = [
  { value: "off", label: "Off" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** The level's dB under the master (custom: the slider's), null when off. */
export function crowdDb(level: CrowdLevel, customDb: number): number | null {
  if (level === "off") return null;
  return level === "custom" ? customDb : PRESET_DB[level];
}

const under = (db: number) => (db === 0 ? "level with the master" : `${-db} dB under the master`);

/** What the level means, beside Hear the crowd. */
export function crowdNote(level: CrowdLevel, customDb: number): string {
  const db = crowdDb(level, customDb);
  if (db === null) return "Only the master during the music.";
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
  const shown = crowdDb(level, customDb) ?? PRESET_DB.low;
  const [draft, setDraft] = useState<number | null>(null);
  const timer = useRef<number | null>(null);
  const send = useRef(onChange);
  send.current = onChange;
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  // the engine's answer arrived: show it
  useEffect(() => setDraft(null), [level, customDb]);

  const slide = (v: number) => {
    setDraft(v);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      send.current("custom", v);
    }, SETTLE_MS);
  };
  const value = draft ?? shown;
  return (
    <div className="crowd-level stack-tight">
      <Segmented<CrowdLevel> label={label} options={CROWD_OPTIONS} value={level} onChange={(v) => onChange(v)} disabled={disabled} describedBy={describedBy} />
      <div className="row crowd-slider">
        <span className="muted term">Exact level</span>
        <Slider
          label={`${label}, exact level`}
          value={value}
          min={CROWD_MIN_DB}
          max={CROWD_MAX_DB}
          step={1}
          onChange={slide}
          disabled={disabled}
          describedBy={describedBy}
          valueText={under(value)}
        />
        <span className="mono crowd-db">{value === 0 ? "0 dB" : `${value} dB`}</span>
      </div>
    </div>
  );
}

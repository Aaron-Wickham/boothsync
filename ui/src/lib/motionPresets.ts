/**
 * Motion strength as a row of presets (Settings, the Motion panel): Off / Low / Medium / High. A preset
 * means the same at every level: the engine scales it by the section type wherever it is set (a drop
 * takes it whole, a verse 60% of it).
 */
import type { EffectSetting } from "../api/types";

export const MOTION_PRESETS = [
  { value: 25, label: "Low" },
  { value: 50, label: "Medium" },
  { value: 75, label: "High" },
];

export type MotionOption = { value: number; label: string; title?: string };

/** The row's options and value (0 is Off); a strength that is none of the presets (saved by an older version) shows as its own option, "Custom". */
export function motionChoice(m: EffectSetting): { value: number; options: MotionOption[] } {
  const value = m.on && m.intensity > 0 ? m.intensity : 0;
  const options: MotionOption[] = [{ value: 0, label: "Off" }, ...MOTION_PRESETS];
  if (value && !MOTION_PRESETS.some((p) => p.value === value)) {
    options.push({ value, label: "Custom", title: `Strength ${value}, set before the presets` });
    options.sort((x, y) => x.value - y.value);
  }
  return { value, options };
}

/** "Off", "Low", "Medium", "High", or "Custom" for a strength that is none of them. */
export const presetName = (m: EffectSetting): string =>
  !m.on || m.intensity <= 0 ? "Off" : (MOTION_PRESETS.find((p) => p.value === m.intensity)?.label ?? "Custom");

/** What picking an option sends: Off keeps the strength for when Motion comes back on. */
export const motionPick = (m: EffectSetting, v: number): EffectSetting => (v === 0 ? { ...m, on: false } : { on: true, intensity: v });

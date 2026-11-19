/** Motion strength as a row of presets (Settings, the Motion panel): Off / Low / Medium / High. */
import type { EffectSetting } from "../api/types";

export const MOTION_PRESETS = [
  { value: 25, label: "Low" },
  { value: 50, label: "Medium" },
  { value: 75, label: "High" },
];

export type MotionOption = { value: number; label: string; title?: string };

/** The row's options and value (0 is Off); a strength that is none of the presets shows as its own option. */
export function motionChoice(m: EffectSetting): { value: number; options: MotionOption[] } {
  const value = m.on && m.intensity > 0 ? m.intensity : 0;
  const options: MotionOption[] = [{ value: 0, label: "Off" }, ...MOTION_PRESETS];
  if (value && !MOTION_PRESETS.some((p) => p.value === value)) {
    options.push({ value, label: String(value), title: `Strength ${value}` });
    options.sort((x, y) => x.value - y.value);
  }
  return { value, options };
}

/** What picking an option sends: Off keeps the strength for when Motion comes back on. */
export const motionPick = (m: EffectSetting, v: number): EffectSetting => (v === 0 ? { ...m, on: false } : { on: true, intensity: v });

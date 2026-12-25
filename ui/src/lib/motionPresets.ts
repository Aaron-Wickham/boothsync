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
const OWN_ZOOM = -1;
/** the zoom is given in %, not as a strength */
const ownZoom = (m: EffectSetting) => m.on && (m.params?.zoom !== undefined || m.params?.zoom_pct !== undefined);

export function motionChoice(m: EffectSetting): { value: number; options: MotionOption[] } {
  if (ownZoom(m)) return { value: OWN_ZOOM, options: [{ value: 0, label: "Off" }, ...MOTION_PRESETS, { value: OWN_ZOOM, label: "Custom" }] };
  const value = m.on && m.intensity > 0 ? m.intensity : 0;
  const options: MotionOption[] = [{ value: 0, label: "Off" }, ...MOTION_PRESETS];
  if (value && !MOTION_PRESETS.some((p) => p.value === value)) {
    options.push({ value, label: "Custom", title: `Strength ${value}, set before the presets` });
    options.sort((x, y) => x.value - y.value);
  }
  return { value, options };
}

/** The engine's presets by what a setting looks like, once they are read (lib/useMotionCatalogue). */
let named: ((m: EffectSetting) => string | null) | null = null;
export const learnPresets = (match: ((m: EffectSetting) => string | null) | null) => void (named = match);

/** A preset's name ("Club"; no motion is the "Still" tile), once the presets are read; else "Off", "Low", "Medium", "High", or "Custom" for a strength that is none of them. */
export const presetName = (m: EffectSetting): string =>
  (named && !m.on ? "Still" : named?.(m)) || strengthName(m);

const strengthName = (m: EffectSetting): string =>
  ownZoom(m) || (m.on && m.inherit_zoom) ? "Custom" : !m.on || m.intensity <= 0 ? "Off" : (MOTION_PRESETS.find((p) => p.value === m.intensity)?.label ?? "Custom");

/** What picking an option sends: Off keeps the strength for when Motion comes back on; a strength takes the
 *  place of a zoom given in %, and leaves the other numbers (ease, punch, shake) as they are. */
export function motionPick(m: EffectSetting, v: number): EffectSetting {
  if (v === 0) return { ...m, on: false };
  if (v === OWN_ZOOM) return m;
  const params = { ...m.params };
  delete params.zoom;
  delete params.zoom_pct;
  return Object.keys(params).length ? { on: true, intensity: v, params } : { on: true, intensity: v };
}

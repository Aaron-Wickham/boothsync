/** The names of the strengths from before the presets (Off / Low / Medium / High), and what a Motion setting is called. */
import type { EffectSetting } from "../api/types";

export const MOTION_PRESETS = [
  { value: 25, label: "Low" },
  { value: 50, label: "Medium" },
  { value: 75, label: "High" },
];

/** the zoom is given in %, not as a strength */
const ownZoom = (m: EffectSetting) => m.on && (m.params?.zoom !== undefined || m.params?.zoom_pct !== undefined);

/** The engine's presets by what a setting looks like, once they are read (lib/useMotionCatalogue). */
let named: ((m: EffectSetting) => string | null) | null = null;
export const learnPresets = (match: ((m: EffectSetting) => string | null) | null) => void (named = match);

/** A preset's name ("Club"; no motion is the "Still" tile), once the presets are read; else "Off", "Low", "Medium", "High", or "Custom" for a strength that is none of them. */
export const presetName = (m: EffectSetting): string =>
  (named && !m.on ? "Still" : named?.(m)) || strengthName(m);

const strengthName = (m: EffectSetting): string =>
  ownZoom(m) || (m.on && m.inherit_zoom) ? "Custom" : !m.on || m.intensity <= 0 ? "Off" : (MOTION_PRESETS.find((p) => p.value === m.intensity)?.label ?? "Custom");

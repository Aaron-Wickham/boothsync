import type { EffectSettings } from "../api/types";

/** the engine's default effect settings, for test fixtures */
export const FX: EffectSettings = {
  punch_in: { on: true, intensity: 50 },
  push_in: { on: true, intensity: 50 },
  pulse: { on: false, intensity: 50 },
  flash: { on: false, intensity: 50 },
  stutter: { on: false, intensity: 50 },
  parts: [],
};

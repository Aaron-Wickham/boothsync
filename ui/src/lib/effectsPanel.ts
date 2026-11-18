import type { EffectKind, EffectSetting, EffectSettings, PartEffects } from "../api/types";

/** The effect rows: Motion runs on every shot. */
export const FX_ORDER: EffectKind[] = ["motion"];
export const FX_NAME: Record<EffectKind, string> = { motion: "Motion" };
export const FX_WHERE: Record<EffectKind, string> = { motion: "Every shot" };

/** The kinds a part's override can hold: Motion for every part. */
export const partKinds = (): EffectKind[] => ["motion"];

const EPS = 1e-6;

// ---- per-part overrides ----

const inside = (o: PartEffects, p: { start: number; end: number }) => o.t >= p.start - EPS && o.t < p.end - EPS;
export const partFxAt = (list: PartEffects[], part: { start: number; end: number }): PartEffects | null => list.find((o) => inside(o, part)) ?? null;

/** The override list with this part's effects replaced (null, or an empty set, drops its override). Keyed by the part's start. */
export function withPartFx(list: PartEffects[], part: { start: number; end: number }, effects: PartEffects["effects"] | null): PartEffects[] {
  const cur = partFxAt(list, part);
  const rest = list.filter((o) => o !== cur);
  if (!effects || Object.keys(effects).length === 0) return rest;
  return [...rest, { t: cur?.t ?? part.start, effects }].sort((a, b) => a.t - b.t);
}

/** An effect's setting for a part: its override, else the project's. */
export const settingFor = (fx: EffectSettings, kind: EffectKind, override: PartEffects | null): EffectSetting => override?.effects[kind] ?? fx[kind];

/** "Motion 50", or "Motion off" */
export function fxSummary(fx: EffectSettings, kinds: EffectKind[]): string {
  return kinds.map((k) => (fx[k].on ? `${FX_NAME[k]} ${fx[k].intensity}` : `${FX_NAME[k]} off`)).join(" · ");
}

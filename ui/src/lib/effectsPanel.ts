import type { EffectiveDrop, EffectKind, EffectSetting, EffectSettings, PartEffects } from "../api/types";
import { needsCheck } from "./songMap";

/** The effect rows, in this order: Motion runs on every shot, Flash lands on drops. */
export const FX_ORDER: EffectKind[] = ["motion", "flash"];
export const FX_NAME: Record<EffectKind, string> = { motion: "Motion", flash: "Flash" };
export const FX_WHERE: Record<EffectKind, string> = { motion: "Every shot", flash: "On drops" };

/** The kinds a part's override can hold: Motion for every part, Flash for a drop part only. */
export const partKinds = (partKind: string): EffectKind[] => (partKind === "drop" ? ["motion", "flash"] : ["motion"]);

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

/** "Motion 50 · Flash off" */
export function fxSummary(fx: EffectSettings, kinds: EffectKind[]): string {
  return kinds.map((k) => (fx[k].on ? `${FX_NAME[k]} ${fx[k].intensity}` : `${FX_NAME[k]} off`)).join(" · ");
}

// ---- why a part has no effects ----

export const NO_FX = {
  untimed: "No Flash here: the drop's time isn't sure.",
  confirm: "Confirm it with Drop time is right to add it.",
  offDownbeat: "No Flash here: the drop isn't on a downbeat.",
};

/** "Drop time is right" is offered for this drop (SongMapActions' rule). */
const canConfirmTime = (d: EffectiveDrop) => needsCheck(d) && !d.off_downbeat && !d.confirmed;

const dropReason = (d: EffectiveDrop): string | null => (d.off_downbeat ? NO_FX.offDownbeat : !d.timed ? `${NO_FX.untimed}${canConfirmTime(d) ? ` ${NO_FX.confirm}` : ""}` : null);

/** The drop a drop part starts on, or the one a build leads into (the visible drop at its end). */
export function dropOf(part: { kind: string; start: number; end: number }, drops: EffectiveDrop[]): EffectiveDrop | null {
  const at = part.kind === "build" ? part.end : part.start;
  return drops.find((d) => d.visible && Math.abs(d.t - at) < 0.05) ?? (part.kind === "drop" ? (drops.find((d) => d.visible && d.t >= part.start - EPS && d.t < part.end - EPS) ?? null) : null);
}

/** The reason a drop part gets no Flash, or null when it can. (Motion needs no drop.) */
export function noFlashReason(part: { kind: string; start: number; end: number }, drops: EffectiveDrop[]): string | null {
  const d = dropOf(part, drops);
  return d ? dropReason(d) : null;
}

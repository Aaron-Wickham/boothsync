import type { EffectiveDrop, EffectKind, EffectSetting, EffectSettings, PartEffects, Shot } from "../api/types";
import { needsCheck } from "./songMap";

/** The effect rows, in the order of the music (build → drop), not the API's order (UX spec, Ruling 3). */
export const FX_ORDER: EffectKind[] = ["push_in", "stutter", "punch_in", "flash", "pulse"];
export const FX_NAME: Record<EffectKind, string> = { push_in: "Push-in", stutter: "Stutter", punch_in: "Punch-in", flash: "Flash", pulse: "Beat pulse" };
export const FX_WHERE: Record<EffectKind, string> = { push_in: "Through builds", stutter: "Before drops", punch_in: "On drops", flash: "On drops", pulse: "Kicks in drops" };

/** The kinds a part's override can hold: a drop part's, a build part's (Ruling 13). */
export const DROP_FX: EffectKind[] = ["punch_in", "flash", "pulse"];
export const BUILD_FX: EffectKind[] = ["push_in", "stutter"];

const EPS = 1e-6;
/** a stutter window is at most 4 beats; consecutive windows are far further apart than the gap between two beats of one */
const WINDOW_GAP_S = 2;

/** How many places each effect was put in this edit (the number after "On drops ·"). */
export function fxPlaces(shots: Shot[]): Record<EffectKind, number> {
  const out: Record<EffectKind, number> = { push_in: 0, stutter: 0, punch_in: 0, flash: 0, pulse: 0 };
  const ramps = new Set<number>();
  const pulseParts = new Set<string>();
  const stutters: number[] = [];
  for (const s of shots)
    for (const e of s.effects) {
      if (e.kind === "punch_in" || e.kind === "flash") out[e.kind]++;
      else if (e.kind === "push_in") ramps.add(e.ramp?.[0] ?? e.start); // every shot of a build carries the same ramp
      else if (e.kind === "pulse") pulseParts.add(s.part_id ?? `t${Math.floor(s.start)}`);
      else stutters.push(e.start);
    }
  out.push_in = ramps.size;
  out.pulse = pulseParts.size;
  stutters.sort((a, b) => a - b);
  out.stutter = stutters.filter((t, i) => i === 0 || t - stutters[i - 1] > WINDOW_GAP_S).length;
  return out;
}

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

/** "Punch-in 50 · Flash off · Beat pulse off" */
export function fxSummary(fx: EffectSettings, kinds: EffectKind[]): string {
  return kinds.map((k) => (fx[k].on ? `${FX_NAME[k]} ${fx[k].intensity}` : `${FX_NAME[k]} off`)).join(" · ");
}

// ---- why a part has no effects ----

export const NO_FX = {
  untimed: "No effects here: the drop's time isn't sure.",
  confirm: "Confirm it with Drop time is right to add them.",
  offDownbeat: "No effects here: the drop isn't on a downbeat.",
  noDrop: "No effects here: this build doesn't lead into a drop.",
};

/** "Drop time is right" is offered for this drop (SongMapActions' rule). */
const canConfirmTime = (d: EffectiveDrop) => needsCheck(d) && !d.off_downbeat && !d.confirmed;

const dropReason = (d: EffectiveDrop): string | null => (d.off_downbeat ? NO_FX.offDownbeat : !d.timed ? `${NO_FX.untimed}${canConfirmTime(d) ? ` ${NO_FX.confirm}` : ""}` : null);

/** The drop a drop part starts on, or the one a build leads into (the visible drop at its end). */
export function dropOf(part: { kind: string; start: number; end: number }, drops: EffectiveDrop[]): EffectiveDrop | null {
  const at = part.kind === "build" ? part.end : part.start;
  return drops.find((d) => d.visible && Math.abs(d.t - at) < 0.05) ?? (part.kind === "drop" ? (drops.find((d) => d.visible && d.t >= part.start - EPS && d.t < part.end - EPS) ?? null) : null);
}

/** The reason a drop or build part gets no effects, or null when it can. */
export function noEffectsReason(part: { kind: string; start: number; end: number }, drops: EffectiveDrop[]): string | null {
  const d = dropOf(part, drops);
  if (!d) return part.kind === "build" ? NO_FX.noDrop : null;
  return dropReason(d);
}

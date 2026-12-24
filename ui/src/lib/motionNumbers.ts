/**
 * Motion's numbers at any level of the ladder: what they come to, and the setting one change makes. Mirrors the
 * engine's `numbers_of`, `_look` (edit/motion_presets.py) and `resolve` (edit/effects.py). Pure.
 *
 * A change at the whole set writes one number into its own setting. Below the whole set it writes only that
 * number (`inherit_zoom`: the zoom still comes from the level under it), so everything else keeps following.
 */
import { PART_KINDS } from "../api/types";
import type { EffectSetting, EffectSettings, MotionField, MotionInfo, MotionParams, MotionPreset, PartKind, ZoomKind } from "../api/types";
import { MOTION_MAX, OUTSIDE_FACTOR, PART_FACTOR } from "./ladder";

export type MotionNumbers = MotionInfo["numbers"];
/** every number but the zoom, which is one per section type */
export type NumberKey = Exclude<keyof MotionParams, "zoom" | "zoom_pct">;
export type NumberValue = number | string | string[];

export const ZOOM_KINDS: ZoomKind[] = [...PART_KINDS, "other"];
export const NUMBER_KEYS: NumberKey[] = [
  "direction", "ease", "punch_pct", "punch_beats", "pulse_pct", "pulse_every", "pulse_kinds", "shake", "shake_speed",
  "pan_pct", "aim", "drop_in", "drop_in_s", "light", "light_pct", "light_beats", "split_pct",
];
/** The numbers that show something, and what each is when it shows nothing. */
const OFF: Partial<MotionNumbers> = { punch_pct: 0, pulse_pct: 0, shake: 0, pan_pct: 0, drop_in: "cut", light: "off", split_pct: 0 };

type Switches = Pick<EffectSettings, "aim_at_dj" | "pan_wides" | "snap_on_drop" | "beat_pulse" | "drop_in">;

/** Python's round(): a half goes to the even number, so the table is the engine's to the last step. */
const round = (x: number) => {
  const f = Math.floor(x);
  return Math.abs(x - f - 0.5) < 1e-9 ? (f % 2 ? f + 1 : f) : Math.round(x);
};

/** The zoom % per section type a strength (Low 25, Medium 50, High 75) stands for. */
export const zoomTable = (intensity: number): Record<ZoomKind, number> =>
  Object.fromEntries(ZOOM_KINDS.map((k) => [k, round((intensity / 100) * MOTION_MAX * 100 * (k === "other" ? OUTSIDE_FACTOR : PART_FACTOR[k]) * 2) / 2])) as Record<ZoomKind, number>;

/** What every number is where no level sets it: the older switches. */
const switchNumbers = (fx: Switches): Omit<MotionNumbers, "zoom"> => {
  const into = fx.drop_in ?? "off";
  return {
    direction: "music", ease: "linear",
    punch_pct: fx.snap_on_drop ? 10 : 0, punch_beats: 0.5,
    pulse_pct: fx.beat_pulse ? 2 : 0, pulse_every: 1, pulse_kinds: ["drop"],
    shake: 0, shake_speed: 0.8, pan_pct: (fx.pan_wides ?? true) ? 1.2 : 0,
    aim: (fx.aim_at_dj ?? true) ? "dj" : "centre",
    drop_in: into === "off" ? "cut" : into, drop_in_s: into === "whip" ? 0.15 : 0.25,
    light: "off", light_pct: 60, light_beats: 4, split_pct: 0,
  };
};

const ownsZoom = (s: EffectSetting) => !s.inherit_zoom || s.params?.zoom !== undefined || s.params?.zoom_pct !== undefined;

/** Every number where `chain` (the settings of a moment, most specific first, the whole set last) decides them. */
export function numbersAt(chain: EffectSetting[], fx: Switches): MotionNumbers {
  const out: Record<string, unknown> = switchNumbers(fx);
  const from = (k: NumberKey) => chain.find((s) => s.params?.[k] !== undefined);
  for (const k of NUMBER_KEYS) {
    const s = from(k);
    if (s) out[k] = s.params![k];
  }
  if (from("drop_in") && !from("drop_in_s")) out.drop_in_s = out.drop_in === "whip" ? 0.15 : 0.25;
  const owner = chain.find(ownsZoom) ?? chain[chain.length - 1];
  const table = zoomTable(owner.intensity);
  const zoom = Object.fromEntries(ZOOM_KINDS.map((k) => [k, !owner.on ? 0 : (owner.params?.zoom?.[k] ?? owner.params?.zoom_pct ?? table[k])]));
  return { ...out, zoom } as MotionNumbers;
}

/** Motion switched off, as numbers: nothing moves. */
const still = (n: MotionNumbers): MotionNumbers => ({ ...n, ...OFF, zoom: Object.fromEntries(ZOOM_KINDS.map((k) => [k, 0])) as MotionNumbers["zoom"] });

/** One place Motion is set: its own setting and the ones it follows. */
export interface MotionUnit {
  /** this level's own setting; the whole set always has one */
  own: EffectSetting | null;
  /** the settings under it, most specific first, the whole set last (empty at the whole set) */
  below: EffectSetting[];
  /** the one section type it covers; null: every type (the whole set, a song) */
  kind: ZoomKind | null;
}
const chainOf = (u: MotionUnit) => (u.own ? [u.own, ...u.below] : u.below);

/** What a level shows: every number, all at rest while Motion is off there. */
export function unitNumbers(u: MotionUnit, fx: Switches): MotionNumbers {
  const chain = chainOf(u);
  const n = numbersAt(chain, fx);
  return chain[0].on ? n : still(n);
}
/** What it would show with no setting of its own. */
export const belowNumbers = (u: MotionUnit, fx: Switches): MotionNumbers => unitNumbers({ ...u, own: null }, fx);

type Params = MotionParams & Record<string, unknown>;

/** The setting a change starts from: this level's own, a sparse new one, or (Motion was off) every number at rest. */
function base(u: MotionUnit, fx: Switches): { setting: EffectSetting; params: Params } {
  const top = chainOf(u)[0];
  if (!top.on) {
    const { zoom, ...rest } = unitNumbers(u, fx);
    return { setting: { on: true, intensity: top.intensity }, params: { ...(u.kind ? { zoom_pct: 0 } : { zoom }), ...rest } };
  }
  if (u.own) return { setting: { ...u.own }, params: { ...u.own.params } };
  return { setting: { on: true, intensity: top.intensity, inherit_zoom: true }, params: {} };
}

/** `v` set for one number. A pulse turned up in a section type that has none adds the type, or nothing would show. */
export function withNumber(u: MotionUnit, fx: Switches, key: NumberKey, v: NumberValue): EffectSetting {
  const { setting, params } = base(u, fx);
  (params as Record<string, unknown>)[key] = v;
  if (key === "pulse_pct" && Number(v) > 0) {
    const has = unitNumbers(u, fx).pulse_kinds;
    if (u.kind && u.kind !== "other" && !has.includes(u.kind)) params.pulse_kinds = [...has, u.kind];
    else if (!has.length) params.pulse_kinds = ["drop"];
  }
  return { ...setting, params: params as MotionParams };
}

/** `v` % of zoom: for one section type of a level that covers them all, or for all the level covers. */
export function withZoom(u: MotionUnit, fx: Switches, kind: ZoomKind, v: number): EffectSetting {
  const { setting, params } = base(u, fx);
  delete setting.inherit_zoom;
  if (u.kind) {
    delete params.zoom;
    params.zoom_pct = v;
  } else {
    // every type is written down: the ones left alone keep what they show now
    delete params.zoom_pct;
    params.zoom = { ...unitNumbers(u, fx).zoom, [kind]: v };
  }
  return { ...setting, params: params as MotionParams };
}

/** One number back to the level below (with the ones that need it); null when nothing of its own is left. */
export function withoutNumber(u: MotionUnit, fx: Switches, key: NumberKey | "zoom", fields: MotionField[]): EffectSetting | null {
  if (!u.own) return null;
  if (u.below.length && !u.below[0].on) {
    // Motion is off below: taking the number out would bring back one from further down, so it goes to rest instead
    const rest = belowNumbers(u, fx);
    const next = key === "zoom" ? withZoom(u, fx, u.kind ?? "other", 0) : withNumber(u, fx, key, rest[key]);
    if (key === "zoom" && !u.kind) next.params!.zoom = rest.zoom;
    const u2 = { ...u, own: next };
    return lookOf(true, unitNumbers(u2, fx)) === lookOf(true, rest) ? null : next;
  }
  const setting: EffectSetting = { ...u.own };
  const params: Params = { ...u.own.params };
  if (key === "zoom") {
    delete params.zoom;
    delete params.zoom_pct;
    setting.inherit_zoom = true;
  } else {
    delete params[key];
    for (const f of fields) if (f.needs === key) delete params[f.key];
  }
  delete setting.params;
  if (Object.keys(params).length) setting.params = params as MotionParams;
  return setting.params || !setting.inherit_zoom ? setting : null;
}

/** Whether this level's own setting has the number, and it differs from the level below. */
export function differs(u: MotionUnit, fx: Switches, key: NumberKey | "zoom"): boolean {
  if (!u.own || !u.below.length || !u.own.on) return false;
  const [a, b] = [unitNumbers(u, fx), belowNumbers(u, fx)];
  const pick = (n: MotionNumbers) => JSON.stringify(key === "zoom" ? (u.kind ? n.zoom[u.kind] : n.zoom) : n[key]);
  return pick(a) !== pick(b);
}

/** Nothing set yet: what a preset's own numbers stand on (as the engine compares them). */
export const NO_SWITCHES: Switches = {};

/** The numbers that show, as one string: two settings with the same look are the same preset. "still" when nothing is on. */
export function lookOf(on: boolean, n: MotionNumbers): string {
  if (!on) return "still";
  const out: Record<string, unknown> = { ...n, pulse_kinds: [...new Set(n.pulse_kinds)].sort() };
  if (!n.pulse_kinds.length) out.pulse_pct = 0;
  if (n.light_pct === 0) out.light = "off";
  const rests: [string, unknown, string[]][] = [
    ["punch_pct", 0, ["punch_beats"]],
    ["pulse_pct", 0, ["pulse_every", "pulse_kinds"]],
    ["shake", 0, ["shake_speed"]],
    ["drop_in", "cut", ["drop_in_s"]],
    ["light", "off", ["light_pct", "light_beats"]],
  ];
  for (const [k, off, rest] of rests) if (out[k] === off) for (const r of rest) delete out[r];
  return JSON.stringify([...NUMBER_KEYS.map((k) => out[k] ?? null), ZOOM_KINDS.map((k) => n.zoom[k])]);
}

export const presetNumbers = (p: MotionPreset): MotionNumbers => unitNumbers({ own: p.setting, below: [], kind: null }, NO_SWITCHES);
const presetLook = (p: MotionPreset) => lookOf(p.setting.on, numbersAt([p.setting], NO_SWITCHES));

/** The preset a level's Motion is, or null (Custom). */
export function presetOf(u: MotionUnit, fx: Switches, presets: MotionPreset[]): MotionPreset | null {
  const chain = chainOf(u);
  const look = lookOf(chain[0].on, numbersAt(chain, fx));
  return presets.find((p) => presetLook(p) === look) ?? null;
}

/** The name of the preset one stored setting is, for the lines that name it; null when it is none. */
export function presetMatcher(presets: MotionPreset[]): (s: EffectSetting) => string | null {
  const names = new Map(presets.map((p) => [presetLook(p), p.name] as const).reverse());
  return (s) => (s.inherit_zoom ? null : (names.get(lookOf(s.on, numbersAt([s], NO_SWITCHES))) ?? null));
}

/** What saving a level's Motion as a preset sends: every number, leaning on nothing else in the project. */
export function savedSetting(u: MotionUnit, fx: Switches): EffectSetting {
  const top = chainOf(u)[0];
  return { on: top.on, intensity: top.intensity, params: numbersAt(chainOf(u), fx) };
}

/** Whether what this number needs is on (a punch length needs a punch). */
export function hasNeed(n: MotionNumbers, f: MotionField): boolean {
  if (!f.needs || f.needs === "zoom" || f.needs === "zoom_pct") return true;
  return n[f.needs] !== (OFF[f.needs] ?? 0);
}

/** `v` kept in a field's range, on its steps. */
export function snapTo(v: number, f: Pick<MotionField, "min" | "max" | "step">): number {
  const step = f.step ?? 1;
  const min = f.min ?? 0;
  const s = min + Math.round((v - min) / step) * step;
  return Number(Math.min(f.max ?? 100, Math.max(min, s)).toFixed(4));
}

export const isPart = (k: ZoomKind | null): k is PartKind => k != null && k !== "other";

/**
 * The settings patches the Cuts panel sends at each level of the ladder (spec §5.2), and the inline
 * question a change asks when more specific settings sit beneath it. Pure; one patch = one request =
 * one undo step. `cover` is the answer "Change it / them too": the broad value goes in and the
 * specific values it would not reach are cleared (or, under a song, pinned to the song's value so the
 * other songs keep their kind setting). Without `cover` only the broad value is sent.
 */
import type { AnalysisData, EditSettings, EditSettingsPatch, Grid, KindOverride, PartKind, PartRate } from "../api/types";
import { effectiveMix, effectiveRate, rangeTargets, type Beneath, type Level } from "./ladder";
import { partSong } from "./songMap";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
export type Field = "rate" | "ratios";
type Ratios = Record<string, number>;
type Keyed = { t: number; rate?: PartRate | null; ratios?: Ratios | null };
type Span = { start: number; end: number };

const EPS = 1e-6;
const RATES: PartRate[] = [2, 4, 8, 16, 32];
const within = (t: number, x: Span) => t >= x.start - EPS && t < x.end - EPS;
const owner = <T extends Span>(items: T[], t: number) => items.find((x) => within(t, x));
const empty = (o: Keyed) => o.rate == null && o.ratios == null;

/**
 * The beats per cut the user picked at a kind or a song (shown with Energy applied) as the value to
 * store there (Energy divides it again): the nearest of 2…32. Only picks `reachable` at that Energy are offered.
 */
export function storedRate(v: number, energy: number): PartRate {
  const want = Math.log2(v * energy);
  return RATES.reduce((best, r) => (Math.abs(Math.log2(r) - want) < Math.abs(Math.log2(best) - want) ? r : best));
}

/** The grid beats in [start, end): a cut's length as the engine counts it (set_length moves the end to the beat `n` after the start). */
export function gridBeats(grid: Pick<Grid, "beats">, start: number, end: number): number {
  const eps = 1e-3;
  return grid.beats.filter((b) => b.t >= start - eps && b.t < end - eps).length;
}

/**
 * The beats per cut a kind or a song can reach at this Energy (its stored 2…32 divided by Energy):
 * Faster 2–16, Normal 2–32, Calmer 4–32. A section's own rate is never scaled, so it reaches all.
 */
export function reachable(energy: number): { min: number; max: number } {
  return { min: Math.max(2, 2 / energy), max: Math.min(32, 32 / energy) };
}

/** Why some Cut every options are off at a kind or a song (null at Normal energy). */
export function reachReason(energy: number): string | null {
  const r = reachable(energy);
  if (r.max < 32) return `Faster energy tops out at every ${r.max} beats. Set Energy to Normal for 32.`;
  if (r.min > 2) return `Calmer energy starts at every ${r.min} beats. Set Energy to Normal for 2.`;
  return null;
}

/** The list with `item`'s override(s) merged (a new one is keyed at the item's midpoint, so moving the item's start on the Drops step cannot hand it to the neighbour) into one, `field` set (or cleared for null); an empty override goes. */
function withKeyed<T extends Keyed>(list: T[], item: Span, field: Field, value: PartRate | Ratios | null): T[] {
  const mine = list.filter((o) => within(o.t, item));
  const rest = list.filter((o) => !within(o.t, item));
  const merged: Keyed = { t: mine[0]?.t ?? (item.start + item.end) / 2 };
  for (const o of mine) {
    if (o.rate != null) merged.rate = o.rate;
    if (o.ratios != null) merged.ratios = o.ratios;
  }
  if (value == null) delete merged[field];
  else if (field === "rate") merged.rate = value as PartRate;
  else merged.ratios = value as Ratios;
  return [...rest, ...(empty(merged) ? [] : [merged as T])].sort((a, b) => a.t - b.t);
}

/** The list with `field` taken off every override inside one of `items` (all of them: null). */
function clearIn<T extends Keyed>(list: T[], items: Span[] | null, field: Field): T[] {
  return list.flatMap((o) => {
    if (items && !items.some((x) => within(o.t, x))) return [o];
    const n = { ...o };
    delete n[field];
    return empty(n) ? [] : [n];
  });
}

const kindsWithout = (map: EditSettings["kind_overrides"], field: Field) => {
  const out: EditSettings["kind_overrides"] = {};
  for (const [k, ko] of Object.entries(map) as [PartKind, KindOverride][]) {
    const n = { ...ko };
    if (field === "rate") {
      delete n.rate;
      delete n.ramp;
    } else delete n.ratios;
    if (n.rate != null || n.ramp != null || n.ratios != null) out[k] = n;
  }
  return out;
};

// ---- whole set ----------------------------------------------------------------------------------------

/** Energy. It scales kind and song rates, so only the sections' own rates are beyond it. */
export function energyPatch(s: EditSettings, _a: Data, energy: EditSettings["energy"], cover: boolean): EditSettingsPatch {
  return cover ? { energy, part_overrides: clearIn(s.part_overrides, null, "rate") } : { energy };
}

/** The whole set's camera mix ({} = equal). */
export function setMixPatch(s: EditSettings, _a: Data, ratios: Ratios, cover: boolean): EditSettingsPatch {
  if (!cover) return { ratios };
  return {
    ratios,
    kind_overrides: kindsWithout(s.kind_overrides, "ratios"),
    song_overrides: clearIn(s.song_overrides, null, "ratios"),
    part_overrides: clearIn(s.part_overrides, null, "ratios"),
  };
}

// ---- a kind -------------------------------------------------------------------------------------------

/** `rate` / `ramp` in beats as shown (Energy applied); null clears. A rate replaces a build's ramp and the other way round. */
export interface KindChange {
  rate?: number | null;
  ramp?: [number, number] | null;
  ratios?: Ratios | null;
}

export function kindPatch(s: EditSettings, a: Data, kind: PartKind, change: KindChange, cover: boolean): EditSettingsPatch {
  const ko: KindOverride = { ...s.kind_overrides[kind] };
  if ("rate" in change) {
    if (change.rate == null) delete ko.rate;
    else {
      ko.rate = storedRate(change.rate, s.energy);
      delete ko.ramp;
    }
  }
  if ("ramp" in change) {
    if (change.ramp == null) delete ko.ramp;
    else {
      ko.ramp = [storedRate(change.ramp[0], s.energy), storedRate(change.ramp[1], s.energy)];
      delete ko.rate;
    }
  }
  if ("ratios" in change) {
    if (change.ratios == null) delete ko.ratios;
    else ko.ratios = change.ratios;
  }
  const kinds = { ...s.kind_overrides };
  if (ko.rate != null || ko.ramp != null || ko.ratios != null) kinds[kind] = ko;
  else delete kinds[kind];
  const patch: EditSettingsPatch = { kind_overrides: kinds };
  if (cover) patch.part_overrides = clearIn(s.part_overrides, a.parts.filter((p) => p.kind === kind), "ratios" in change ? "ratios" : "rate");
  return patch;
}

// ---- a song -------------------------------------------------------------------------------------------

/** `rate` in beats as shown (Energy applied), null = Auto (follow the kinds); `ratios` null = the project mix. */
export interface SongChange {
  rate?: number | null;
  ratios?: Ratios | null;
}

export function songPatch(s: EditSettings, a: Data, songId: string, change: SongChange, cover: boolean): EditSettingsPatch {
  const song = a.songs.find((x) => x.id === songId);
  if (!song) return {};
  const field: Field = "ratios" in change ? "ratios" : "rate";
  const raw = field === "rate" ? change.rate : change.ratios;
  const stored = raw == null ? null : field === "rate" ? storedRate(raw as number, s.energy) : (raw as Ratios);
  const patch: EditSettingsPatch = { song_overrides: withKeyed(s.song_overrides, song, field, stored) };
  if (cover && raw != null) {
    // this song's sections lose their own value; a section type's value wins over a song's, so it goes
    // too, in every song (the question's button says so)
    const inSong = a.parts.filter((p) => partSong(a as AnalysisData, p)?.song.id === songId);
    patch.part_overrides = clearIn(s.part_overrides, inSong, field);
    const kinds = new Set(inSong.map((p) => p.kind));
    const touched = Object.fromEntries(Object.entries(s.kind_overrides).filter(([k]) => kinds.has(k as PartKind)));
    const kept = Object.fromEntries(Object.entries(s.kind_overrides).filter(([k]) => !kinds.has(k as PartKind)));
    patch.kind_overrides = { ...kept, ...kindsWithout(touched, field) };
  }
  return patch;
}

// ---- a section or a range -----------------------------------------------------------------------------

/** One section's or a range's sections' value (section rates are never scaled by Energy); null clears. */
export interface SectionChange {
  rate?: PartRate | null;
  ratios?: Ratios | null;
}

/** The sections' value, each section its own override (all in one patch). */
export function partsPatch(s: EditSettings, parts: Span[], change: SectionChange): EditSettingsPatch {
  let list = s.part_overrides;
  for (const p of parts) {
    if ("rate" in change) list = withKeyed(list, p, "rate", change.rate ?? null);
    if ("ratios" in change) list = withKeyed(list, p, "ratios", change.ratios ?? null);
  }
  return { part_overrides: list };
}

/** A range writes to every section it covers ("Applies to 3 sections"). */
export const rangePatch = (s: EditSettings, a: Data, range: Span, change: SectionChange): EditSettingsPatch => partsPatch(s, rangeTargets(range, a), change);

// ---- the inline question ------------------------------------------------------------------------------

/** "every 8 beats", "16 → 2 beats", "60 / 40" */
export function valueText(level: Level, s: EditSettings, a: Data, field: Field): string {
  if (field === "ratios") {
    const r = effectiveMix(level, s, a).ratios;
    return r === "mixed" ? "mixed" : Object.keys(r).length ? Object.values(r).join(" / ") : "even";
  }
  const r = effectiveRate(level, s, a);
  if (typeof r.beats === "number") return `every ${r.beats} beats`;
  if (r.beats === "ramp" && r.ramp) return `${r.ramp[0]} to ${r.ramp[1]} beats`;
  return r.beats;
}

const beneathLevel = (b: Beneath, a: Data): Level | null => {
  if (b.kind === "song") {
    const song = a.songs.find((x) => Math.abs(x.start - b.t) <= EPS);
    return song ? { kind: "song", songId: song.id } : null;
  }
  const p = owner(a.parts, b.t);
  if (!p) return null;
  return b.kind === "section" ? { kind: "section", partId: p.id } : { kind: "kind", part: p.kind };
};

const possessive = (label: string) => (label.endsWith("s") ? `${label}'` : `${label}'s`);

export interface Question {
  text: string;
  change: string;
  keep: string;
}

/**
 * The inline question for settings a change would not reach (null: none, send at once). Under a song
 * a section type's setting wins and is shared by every song: the question says so, and so does its button.
 */
export function beneathQuestion(beneath: Beneath[], s: EditSettings, a: Data, field: Field, at?: Level): Question | null {
  if (!beneath.length) return null;
  const kindUnderSong = at?.kind === "song" && beneath.some((b) => b.kind === "kindOf");
  if (beneath.length === 1) {
    const b = beneath[0];
    const lv = beneathLevel(b, a);
    const value = lv ? ` (${valueText(lv, s, a, field)})` : "";
    // a section type is many ("All drops have their own")
    const many = b.kind === "kindOf";
    const own = `${b.label} ${many ? "have their" : "has its"} own setting${value}`;
    const keep = many ? "Keep theirs" : `Keep ${possessive(b.label)}`;
    if (kindUnderSong) return { text: `${own}, which wins over a song's setting.`, change: `Change ${b.label.toLowerCase()} too, in every song`, keep };
    return { text: `${own}.`, change: many ? "Change them too" : "Change it too", keep };
  }
  if (kindUnderSong)
    return { text: `${beneath.length} settings below have their own setting. Section types win over a song's setting.`, change: "Change the section types too, in every song", keep: "Keep theirs" };
  const kinds = new Set(beneath.map((b) => b.kind));
  const noun = kinds.size > 1 ? "settings below" : kinds.has("song") ? "songs" : kinds.has("kindOf") ? "section types" : "sections";
  return { text: `${beneath.length} ${noun} have their own setting.`, change: "Change them too", keep: "Keep theirs" };
}


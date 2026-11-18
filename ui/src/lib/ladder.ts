/**
 * The editing ladder (spec §5.2): levels from the whole set down to one cut, the value in force at
 * each, where it comes from, and what a change there would leave in place. Pure; mirrors the engine's
 * resolution (edit/cadence.rate_levels, edit/generate.MixTargets): section › kind › song › whole set.
 * A range is not a stored level: it writes to the sections it covers.
 */
import type { AnalysisData, Edit, EditSettings, EffectivePart, EffectiveSong, PartKind, Shot } from "../api/types";
import { energyWord, kindDefault, OUTSIDE_RATE, scaleRate, whyCut } from "./editPanel";
import { dropNumber, kindWord, partSong, songName } from "./songMap";

export type Level =
  | { kind: "set" }
  | { kind: "kind"; part: PartKind }
  | { kind: "song"; songId: string }
  | { kind: "section"; partId: string }
  | { kind: "range"; start: number; end: number }
  | { kind: "cut"; t: number };

/** Where a value comes from, most specific last. */
export type Source = "set" | "kind" | "song" | "section";

export interface Crumb {
  label: string;
  level: Level;
}

export interface RateResult {
  /** "ramp": a build's speed-up (see `ramp`); "kinds": each section type its own; "mixed": a range with different values */
  beats: number | "ramp" | "kinds" | "mixed";
  ramp?: [number, number];
  from: Source;
  text: string;
  /** why a kind reads "Mixed": "Some songs set their own rate" */
  note?: string;
}

export interface MixResult {
  ratios: Record<string, number> | "mixed";
  from: Source;
  text: string;
  note?: string;
}

export interface Beneath {
  label: string;
  t: number;
  kind: "section" | "song" | "kindOf";
}

export interface CustomMark {
  t: number;
  level: "section" | "song" | "cut";
}

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
type Shots = Pick<Edit, "shots">;

const EPS = 1e-6;
/** a drop section starts on its drop; allow for rounding */
const DROP_TOL = 0.01;
const SET: Level = { kind: "set" };

// ---- names --------------------------------------------------------------------------------------------

const KIND_PLURAL: Record<PartKind, string> = { drop: "drops", build: "builds", groove: "grooves", calm: "calm", mix: "mixes" };
/** "drops", "calm", "mixes" */
export const kindPlural = (k: PartKind) => KIND_PLURAL[k];
/** "All drops" */
export const kindName = (k: PartKind) => `All ${KIND_PLURAL[k]}`;

/**
 * A section's name, matching the rest of the app: the user's name, else "{Kind} {k}" counted within
 * its song. A drop section takes its drop flag's number (dropNumber: "Drop 1 · Song 2"); other kinds
 * count that kind within the song the same way. `withSong` appends " · {song}" for places where the
 * song isn't clear from context (crumbs, lists of sections, undo labels).
 */
export function sectionName(p: EffectivePart, a: Data, withSong = false): string {
  const song = songOf(a, p);
  const tail = withSong && song ? ` · ${songLabel(a, song)}` : "";
  if (p.name) return `${p.name}${tail}`;
  const n = sectionNumber(p, a, song);
  return `${kindWord(p.kind)}${n ? ` ${n}` : ""}${tail}`;
}

function sectionNumber(p: EffectivePart, a: Data, song: EffectiveSong | null): number | null {
  if (p.kind === "drop") {
    const d = (a.drops ?? []).find((x) => x.visible && x.t >= p.start - DROP_TOL && x.t < p.end - EPS);
    if (d) return dropNumber(a as AnalysisData, d);
  }
  const same = a.parts.filter((x) => x.kind === p.kind && songOf(a, x)?.id === song?.id);
  const i = same.findIndex((x) => x.id === p.id);
  return i < 0 ? null : i + 1;
}

const songLabel = (a: Data, s: EffectiveSong) => songName(s, a.songs.indexOf(s));

/** "Cut {n}", n the shot's 1-based place in the edit. */
export function cutLabel(shot: Pick<Shot, "start">, edit: Shots): string {
  let i = edit.shots.indexOf(shot as Shot);
  if (i < 0) i = edit.shots.findIndex((s) => Math.abs(s.start - shot.start) <= EPS);
  return i < 0 ? "Cut" : `Cut ${i + 1}`;
}

// ---- lookups ------------------------------------------------------------------------------------------

/** What's under the cursor: like `owner`, but the set's very end still belongs to the last item. */
const containing = <T extends { start: number; end: number }>(items: T[], t: number): T | undefined =>
  owner(items, t) ?? (items.length && Math.abs(t - items[items.length - 1].end) <= EPS ? items[items.length - 1] : undefined);
/** The item an override belongs to: the engine's strict rule (effective._containing), start <= t < end. */
const owner = <T extends { start: number; end: number }>(items: T[], t: number): T | undefined =>
  items.find((x) => t >= x.start - EPS && t < x.end - EPS);

const shotAtT = (shots: Shot[], t: number) => shots.find((s) => t >= s.start - EPS && t < s.end - EPS) ?? null;
const songOf = (a: Data, p: EffectivePart) => partSong(a as AnalysisData, p)?.song ?? null;
const partById = (a: Data, id: string | null) => (id == null ? undefined : a.parts.find((p) => p.id === id));

/** A mix counts as set only with at least one camera: an empty mix falls through to the next level. */
const mixSet = (r: Record<string, number> | null | undefined): r is Record<string, number> => r != null && Object.keys(r).length > 0;

type Field = "rate" | "ratios";
const hasField = (o: { rate?: number | null; ratios?: Record<string, number> | null }, f: Field) => (f === "rate" ? o.rate != null : mixSet(o.ratios));
const kindHas = (s: EditSettings, k: PartKind, f: Field) => {
  const ko = s.kind_overrides[k];
  if (!ko) return false;
  return f === "rate" ? ko.rate != null || (k === "build" && ko.ramp != null) : mixSet(ko.ratios);
};
/** The last part override inside `p` that sets the field (the engine applies them in order). */
const partOverride = (s: EditSettings, a: Data, p: EffectivePart, f: Field) =>
  [...s.part_overrides].reverse().find((o) => hasField(o, f) && owner(a.parts, o.t) === p);
const songOverride = (s: EditSettings, a: Data, song: EffectiveSong, f: Field) =>
  [...s.song_overrides].reverse().find((o) => hasField(o, f) && owner(a.songs, o.t) === song);

/** The sections a range covers ("Applies to 3 sections"), in either drag direction. */
export function rangeTargets(range: { start: number; end: number }, a: Data): EffectivePart[] {
  const lo = Math.min(range.start, range.end);
  const hi = Math.max(range.start, range.end);
  return a.parts.filter((p) => p.end > lo + EPS && p.start < hi - EPS);
}

/** Whether a song with its own value holds a section of this kind (a kind with no value of its own then reads "Mixed"). */
const songsSetOwn = (k: PartKind, s: EditSettings, a: Data, f: Field) =>
  a.parts.some((p) => {
    if (p.kind !== k) return false;
    const song = songOf(a, p);
    return song != null && songOverride(s, a, song, f) != null;
  });

// ---- rate ---------------------------------------------------------------------------------------------

type RateVal = { beats: number } | { ramp: [number, number] } | { kinds: true };
interface Resolved<V> {
  val: V;
  from: Source;
  /** in a sentence: "whole set", "all drops", "Song 2", "Drop 2" */
  source: string;
  /** as a level: "Whole set", "All drops", "Song 2", "Drop 2" */
  name: string;
}

const fromSet = <V>(val: V): Resolved<V> => ({ val, from: "set", source: "whole set", name: "Whole set" });
const fromKind = <V>(k: PartKind, val: V): Resolved<V> => ({ val, from: "kind", source: `all ${kindPlural(k)}`, name: kindName(k) });
const fromSong = <V>(a: Data, song: EffectiveSong, val: V): Resolved<V> => {
  const n = songLabel(a, song);
  return { val, from: "song", source: n, name: n };
};
const fromSection = <V>(a: Data, p: EffectivePart, val: V): Resolved<V> => {
  const n = sectionName(p, a);
  return { val, from: "section", source: n, name: n };
};

const defaultRate = (k: PartKind, energy: number): RateVal => {
  const d = kindDefault(k, energy);
  return typeof d === "number" ? { beats: d } : { ramp: d };
};

function kindRate(k: PartKind, s: EditSettings): Resolved<RateVal> | null {
  const ko = s.kind_overrides[k];
  if (ko?.rate != null) return fromKind(k, { beats: scaleRate(ko.rate, s.energy) });
  if (k === "build" && ko?.ramp != null) return fromKind(k, { ramp: [scaleRate(ko.ramp[0], s.energy), scaleRate(ko.ramp[1], s.energy)] });
  return null;
}

function songRate(s: EditSettings, a: Data, song: EffectiveSong | null): Resolved<RateVal> | null {
  const o = song ? songOverride(s, a, song, "rate") : undefined;
  return song && o?.rate != null ? fromSong(a, song, { beats: scaleRate(o.rate, s.energy) }) : null;
}

function partRate(p: EffectivePart, s: EditSettings, a: Data, skipSection = false): Resolved<RateVal> {
  const o = skipSection ? undefined : partOverride(s, a, p, "rate");
  if (o?.rate != null) return fromSection(a, p, { beats: o.rate });
  return kindRate(p.kind, s) ?? songRate(s, a, songOf(a, p)) ?? fromSet(defaultRate(p.kind, s.energy));
}

function pointRate(t: number, s: EditSettings, a: Data): Resolved<RateVal> {
  const p = containing(a.parts, t);
  if (p) return partRate(p, s, a);
  return songRate(s, a, containing(a.songs, t) ?? null) ?? fromSet({ beats: scaleRate(OUTSIDE_RATE, s.energy) });
}

const rateValue = (v: RateVal) => ("beats" in v ? `${v.beats} beats` : "ramp" in v ? `${v.ramp[0]} → ${v.ramp[1]} beats` : "by section type");

function rateLine(r: Resolved<RateVal>, energy: number): string {
  const v = r.val;
  const head =
    "beats" in v
      ? `Cut every ${v.beats} beats · from ${r.source}`
      : "ramp" in v
        ? `Speed up into the drop: ${v.ramp[0]} → ${v.ramp[1]} beats · from ${r.source}`
        : "Each section type has its own rate";
  return r.from === "set" ? `${head} · ${energyWord(energy)} energy` : head;
}

const customLine = (levelName: string, next: { name: string }, value: string) => `Custom for ${levelName} · ${next.name}: ${value} · ↺ Reset`;

function rateResult(r: Resolved<RateVal>, text: string): RateResult {
  const v = r.val;
  if ("beats" in v) return { beats: v.beats, from: r.from, text };
  if ("ramp" in v) return { beats: "ramp", ramp: v.ramp, from: r.from, text };
  return { beats: "kinds", from: r.from, text };
}
const plainRate = (r: Resolved<RateVal>, s: EditSettings) => rateResult(r, rateLine(r, s.energy));

/**
 * The cut rate in force at a level and where it comes from. A level with its own value reads
 * "Custom for … · {next level}: {its value} · ↺ Reset"; a cut or a range reports its section's value.
 */
export function effectiveRate(level: Level, s: EditSettings, a: Data): RateResult {
  const kinds = fromSet<RateVal>({ kinds: true });
  switch (level.kind) {
    case "set":
      return plainRate(kinds, s);
    case "kind": {
      const own = kindRate(level.part, s);
      const next = fromSet(defaultRate(level.part, s.energy));
      if (own) return rateResult(own, customLine(`all ${kindPlural(level.part)}`, next, rateValue(next.val)));
      if (songsSetOwn(level.part, s, a, "rate")) return { beats: "mixed", from: "song", text: "Mixed", note: "Some songs set their own rate" };
      return plainRate(next, s);
    }
    case "song": {
      const song = a.songs.find((x) => x.id === level.songId) ?? null;
      const own = songRate(s, a, song);
      return own && song ? rateResult(own, customLine(songLabel(a, song), kinds, rateValue(kinds.val))) : plainRate(kinds, s);
    }
    case "section": {
      const p = partById(a, level.partId);
      if (!p) return plainRate(kinds, s);
      const r = partRate(p, s, a);
      if (r.from !== "section") return plainRate(r, s);
      const next = partRate(p, s, a, true);
      return rateResult(r, customLine(sectionName(p, a), next, rateValue(next.val)));
    }
    case "cut":
      return plainRate(pointRate(level.t, s, a), s);
    case "range": {
      const parts = rangeTargets(level, a);
      if (!parts.length) return plainRate(pointRate(Math.min(level.start, level.end), s, a), s);
      const all = parts.map((p) => partRate(p, s, a));
      const first = plainRate(all[0], s);
      if (all.every((x) => plainRate(x, s).text === first.text)) return first;
      if (!all.every((x) => rateValue(x.val) === rateValue(all[0].val))) return { beats: "mixed", from: "section", text: "Mixed" };
      const several: Resolved<RateVal> = { ...all[0], from: "section", source: "several levels" };
      return rateResult(several, rateLine(several, s.energy));
    }
  }
}

// ---- camera mix ---------------------------------------------------------------------------------------

type Mix = Record<string, number>;

function partMix(p: EffectivePart, s: EditSettings, a: Data, skipSection = false): Resolved<Mix> {
  const o = skipSection ? undefined : partOverride(s, a, p, "ratios");
  if (o && mixSet(o.ratios)) return fromSection(a, p, o.ratios);
  const ko = s.kind_overrides[p.kind];
  if (mixSet(ko?.ratios)) return fromKind(p.kind, ko.ratios);
  return songMix(s, a, songOf(a, p)) ?? fromSet(s.ratios);
}

function songMix(s: EditSettings, a: Data, song: EffectiveSong | null): Resolved<Mix> | null {
  const o = song ? songOverride(s, a, song, "ratios") : undefined;
  return song && o && mixSet(o.ratios) ? fromSong(a, song, o.ratios) : null;
}

function pointMix(t: number, s: EditSettings, a: Data): Resolved<Mix> {
  const p = containing(a.parts, t);
  if (p) return partMix(p, s, a);
  return songMix(s, a, containing(a.songs, t) ?? null) ?? fromSet(s.ratios);
}

/** "60 / 40" in the mix's camera order; "even" for no targets (an equal split). */
const mixValue = (m: Mix) => (Object.keys(m).length ? Object.values(m).join(" / ") : "even");
const plainMix = (r: Resolved<Mix>): MixResult => ({ ratios: r.val, from: r.from, text: `Camera mix · from ${r.source}` });
const customMix = (r: Resolved<Mix>, levelName: string, next: Resolved<Mix>): MixResult => ({
  ratios: r.val,
  from: r.from,
  text: customLine(levelName, next, mixValue(next.val)),
});

/** The camera mix in force at a level and where it comes from (same rules as `effectiveRate`). */
export function effectiveMix(level: Level, s: EditSettings, a: Data): MixResult {
  const whole = fromSet(s.ratios);
  switch (level.kind) {
    case "set":
      return plainMix(whole);
    case "kind": {
      const ko = s.kind_overrides[level.part];
      if (mixSet(ko?.ratios)) return customMix(fromKind(level.part, ko.ratios), `all ${kindPlural(level.part)}`, whole);
      if (songsSetOwn(level.part, s, a, "ratios")) return { ratios: "mixed", from: "song", text: "Mixed", note: "Some songs set their own camera mix" };
      return plainMix(whole);
    }
    case "song": {
      const song = a.songs.find((x) => x.id === level.songId) ?? null;
      const own = songMix(s, a, song);
      return own && song ? customMix(own, songLabel(a, song), whole) : plainMix(whole);
    }
    case "section": {
      const p = partById(a, level.partId);
      if (!p) return plainMix(whole);
      const r = partMix(p, s, a);
      return r.from === "section" ? customMix(r, sectionName(p, a), partMix(p, s, a, true)) : plainMix(r);
    }
    case "cut":
      return plainMix(pointMix(level.t, s, a));
    case "range": {
      const parts = rangeTargets(level, a);
      if (!parts.length) return plainMix(pointMix(Math.min(level.start, level.end), s, a));
      const all = parts.map((p) => partMix(p, s, a));
      const value = (m: Resolved<Mix>) => JSON.stringify(m.val);
      if (!all.every((x) => value(x) === value(all[0]))) return { ratios: "mixed", from: "section", text: "Mixed" };
      if (all.every((x) => x.source === all[0].source)) return plainMix(all[0]);
      return plainMix({ ...all[0], from: "section", source: "several levels" });
    }
  }
}

// ---- overrides beneath --------------------------------------------------------------------------------

/**
 * The more specific settings a change at `level` would not reach (they keep winning): at the whole
 * set every kind, song and section with its own value; at a kind its sections; at a song its kinds
 * and sections. Nothing sits beneath a section, a range (it writes to sections) or a cut.
 */
export function overridesBeneath(level: Level, s: EditSettings, a: Data, field: Field): Beneath[] {
  const withSong = level.kind !== "song";
  const sections = (parts: EffectivePart[]): Beneath[] =>
    parts.filter((p) => partOverride(s, a, p, field)).map((p) => ({ label: sectionName(p, a, withSong), t: p.start, kind: "section" }));
  const kinds = (parts: EffectivePart[]): Beneath[] => {
    const seen = new Set<PartKind>();
    const out: Beneath[] = [];
    for (const p of parts) {
      if (seen.has(p.kind)) continue;
      seen.add(p.kind);
      if (kindHas(s, p.kind, field)) out.push({ label: kindName(p.kind), t: p.start, kind: "kindOf" });
    }
    return out;
  };
  switch (level.kind) {
    case "set": {
      const songs: Beneath[] = a.songs.filter((x) => songOverride(s, a, x, field)).map((x) => ({ label: songLabel(a, x), t: x.start, kind: "song" }));
      return [...kinds(a.parts), ...songs, ...sections(a.parts)];
    }
    case "kind":
      return sections(a.parts.filter((p) => p.kind === level.part));
    case "song": {
      const inSong = a.parts.filter((p) => songOf(a, p)?.id === level.songId);
      return [...kinds(inSong), ...sections(inSong)];
    }
    default:
      return [];
  }
}

// ---- crumbs -------------------------------------------------------------------------------------------

/** "Whole set › All drops › Drop 2 › Cut 47"; each crumb moves the panel to its level. */
export function crumbs(level: Level, a: Data, edit: Shots | null): Crumb[] {
  const top: Crumb = { label: "Whole set", level: SET };
  const sectionPath = (p: EffectivePart): Crumb[] => [
    { label: kindName(p.kind), level: { kind: "kind", part: p.kind } },
    { label: sectionName(p, a, true), level: { kind: "section", partId: p.id } },
  ];
  switch (level.kind) {
    case "set":
      return [top];
    case "kind":
      return [top, { label: kindName(level.part), level }];
    case "song": {
      const i = a.songs.findIndex((x) => x.id === level.songId);
      return i < 0 ? [top] : [top, { label: songName(a.songs[i], i), level }];
    }
    case "section": {
      const p = partById(a, level.partId);
      return p ? [top, ...sectionPath(p)] : [top];
    }
    case "range": {
      const n = rangeTargets(level, a).length;
      return [top, { label: `${n} section${n === 1 ? "" : "s"}`, level }];
    }
    case "cut": {
      const shot = edit ? shotAtT(edit.shots, level.t) : null;
      const p = partById(a, shot?.part_id ?? null) ?? containing(a.parts, level.t);
      const label = shot && edit ? cutLabel(shot, edit) : "Cut";
      return [top, ...(p ? sectionPath(p) : []), { label, level }];
    }
  }
}

// ---- why a cut is here --------------------------------------------------------------------------------

/** Why this cut is here, in plain words; an old edit's shot (no rate) reads today's `whyCut`. */
export function whyText(shot: Shot, a: Data): string {
  switch (shot.cut) {
    case "drop":
      return "On the drop";
    case "start":
      return "Start of the set";
    case "lock":
      return "Next to a cut you set";
    case "hand":
      return "Set by hand";
  }
  if (shot.flags.includes("held_unsure")) return "Held through an unclear beat";
  const rate = shot.rate;
  if (rate != null && shot.level) {
    const p = partById(a, shot.part_id);
    if (shot.level === "section" && p) return `Every ${rate} beats in ${sectionName(p, a)}`;
    if (shot.level === "kind" && p) return `Every ${rate} beats · all ${kindPlural(p.kind)}`;
    if (shot.level === "song") {
      const song = containing(a.songs, shot.start);
      if (song) return `Every ${rate} beats in ${songLabel(a, song)}`;
    }
    if (shot.level === "set") return `Every ${rate} beats`;
  }
  return whyCut(shot.cut);
}

// ---- custom dots --------------------------------------------------------------------------------------

/** Where the timeline draws the amber custom dot: sections and songs with their own setting, cuts set by hand (locked). */
export function customMarks(s: EditSettings, edit: Shots | null, a: Data): CustomMark[] {
  const out = new Map<string, CustomMark>();
  const add = (m: CustomMark) => out.set(`${m.level}:${m.t}`, m);
  const custom = (o: { rate?: number | null; ratios?: Record<string, number> | null }) => hasField(o, "rate") || hasField(o, "ratios");
  for (const o of s.part_overrides) {
    const p = custom(o) ? owner(a.parts, o.t) : undefined;
    if (p) add({ t: p.start, level: "section" });
  }
  for (const o of s.song_overrides) {
    const song = custom(o) ? owner(a.songs, o.t) : undefined;
    if (song) add({ t: song.start, level: "song" });
  }
  for (const sh of edit?.shots ?? []) if (sh.locked) add({ t: sh.start, level: "cut" });
  return [...out.values()].sort((x, y) => x.t - y.t);
}

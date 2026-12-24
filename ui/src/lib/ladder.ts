/**
 * The editing ladder (spec §5.2): levels from the whole set down to one cut, the value in force at
 * each, where it comes from, and what a change there would leave in place. Pure; mirrors the engine's
 * resolution (edit/cadence.rate_levels, edit/generate.MixTargets): section › kind › song › whole set.
 * Motion (edit/effects.motion_at) adds the cut on top: cut › section › kind › song › whole set.
 * A range is not a stored level: it writes to the sections it covers.
 */
import { PART_KINDS } from "../api/types";
import type { AnalysisData, Edit, EditSettings, EffectivePart, EffectiveSong, EffectSetting, EffectSettings, PartKind, Shot, ZoomKind } from "../api/types";
import { energyWord, kindDefault, OUTSIDE_RATE, scaleRate, whyCut } from "./editPanel";
import { motionDirection } from "./effects";
import { presetName } from "./motionPresets";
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

const KIND_PLURAL: Record<PartKind, string> = {
  intro: "intros", verse: "verses", hook: "hooks", groove: "grooves", build: "builds", drop: "drops", breakdown: "breakdowns", outro: "outros", mix: "mixes",
};
/** "drops", "breakdowns", "mixes" */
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

/** The 1-based number of the cut shot `i` belongs to: a "continue" piece (the same camera's next file) is part of the cut before it. */
export function cutNumber(shots: Pick<Shot, "cut">[], i: number): number {
  let n = 0;
  for (let k = 0; k <= i && k < shots.length; k++) if (k === 0 || shots[k].cut !== "continue") n++;
  return n;
}

/** How many cuts a run of shots in time order holds: a "continue" piece is part of the cut before it. */
export function cutCount(shots: Pick<Shot, "cut">[]): number {
  let n = 0;
  for (let k = 0; k < shots.length; k++) if (k === 0 || shots[k].cut !== "continue") n++;
  return n;
}

/** "Cut {n}", n the cut's 1-based place in the edit (a "continue" piece carries the number of its cut). */
export function cutLabel(shot: Pick<Shot, "start">, edit: Shots): string {
  let i = edit.shots.indexOf(shot as Shot);
  if (i < 0) i = edit.shots.findIndex((s) => Math.abs(s.start - shot.start) <= EPS);
  return i < 0 ? "Cut" : `Cut ${cutNumber(edit.shots, i)}`;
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

const rateValue = (v: RateVal) => ("beats" in v ? `${v.beats} beats` : "ramp" in v ? `${v.ramp[0]} to ${v.ramp[1]} beats` : "by section type");

function rateLine(r: Resolved<RateVal>, energy: number): string {
  const v = r.val;
  const head =
    "beats" in v
      ? `Cut every ${v.beats} beats · from ${r.source}`
      : "ramp" in v
        ? `Speed up into the drop: ${v.ramp[0]} to ${v.ramp[1]} beats · from ${r.source}`
        : "Each section type has its own rate";
  return r.from === "set" ? `${head} · ${energyWord(energy)} energy` : head;
}

const customLine = (levelName: string, next: { name: string }, value: string) => `Custom for ${levelName} · ${next.name}: ${value} · Reset`;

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

/** Whose ladder it is: the full set's, or one clip's (Whole clip, a section, a range, a cut: no song or section type level). */
export type LadderScope = "set" | "clip";

/** A level the scope has: a clip's ladder has no song or section type, so those read as the whole clip. */
export const inScope = (level: Level, scope: LadderScope): Level => (scope === "clip" && (level.kind === "song" || level.kind === "kind") ? SET : level);

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALL_KINDS: PartKind[] = PART_KINDS;

/**
 * The ladder's words for the scope. In a clip's ladder "whole set" reads "whole clip", and a value that comes
 * from a section type or a song (its copied settings keep those, but its ladder has no such level) reads
 * as from the whole clip: "· from all drops" / "· from Song 2" → "· from whole clip", "· All drops: 40" →
 * "· Whole clip: 40".
 */
export function scopeWords(text: string, scope: LadderScope, a?: Data | null): string {
  if (scope !== "clip") return text;
  let out = text.replace(/Whole set/g, "Whole clip").replace(/whole set/g, "whole clip");
  const names = [...ALL_KINDS.flatMap((k) => [kindName(k), `all ${kindPlural(k)}`]), ...(a?.songs ?? []).map((x, i) => songName(x, i))];
  for (const n of names.sort((x, y) => y.length - x.length)) {
    const e = escapeRe(n);
    out = out.replace(new RegExp(`· from ${e}(?= ·|$)`, "g"), "· from whole clip").replace(new RegExp(`· ${e}: `, "g"), "· Whole clip: ").replace(new RegExp(`^From ${e}: `), "From Whole clip: ");
  }
  return out;
}

/** "Whole set › All drops › Drop 2 › Cut 47" (a clip's: "Whole clip › Drop 2 › Cut 5"); each crumb moves the panel to its level. */
export function crumbs(level: Level, a: Data, edit: Shots | null, scope: LadderScope = "set"): Crumb[] {
  const clip = scope === "clip";
  const top: Crumb = { label: clip ? "Whole clip" : "Whole set", level: SET };
  const sectionPath = (p: EffectivePart): Crumb[] => [
    ...(clip ? [] : [{ label: kindName(p.kind), level: { kind: "kind", part: p.kind } as Level }]),
    { label: sectionName(p, a, true), level: { kind: "section", partId: p.id } },
  ];
  if (clip && (level.kind === "kind" || level.kind === "song")) return [top];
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
    case "song":
      return "Start of a song";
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

/** Where the timeline draws the accent custom dot: sections and songs with their own setting, cuts set by hand (locked). */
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

// ---- motion -------------------------------------------------------------------------------------------

/**
 * Mirrors engine/src/boothsync/edit/effects.py: the zoom at strength 100 on a drop, each part kind's factor
 * and the factor outside every part. Every level's strength is scaled by the factor of the part it lands
 * in, so a preset (Low / Medium / High) means the same zoom wherever it is set; the camera's zoom (Full /
 * Half / Off, lib/cameraZoom) multiplies it on that camera's cuts.
 */
export const MOTION_MAX = 0.12;
/** the biggest zoom a preset reaches: High (75) on a drop, on a Full camera */
export const MOTION_TOP = 0.75 * MOTION_MAX;
export const PART_FACTOR: Record<PartKind, number> = { drop: 1, build: 0.85, hook: 0.75, verse: 0.6, groove: 0.6, mix: 0.5, intro: 0.45, breakdown: 0.4, outro: 0.4 };
export const OUTSIDE_FACTOR = 0.5;

/** Each camera's zoom multiplier by id (lib/cameraZoom cameraZoomMap); a camera not in it takes 1. */
export type CamZoom = Record<string, number>;
const camOf = (shot: Pick<Shot, "camera_id"> | null | undefined, cams?: CamZoom | null) => (shot?.camera_id != null && cams ? (cams[shot.camera_id] ?? 1) : 1);

/** Where a Motion value comes from: the ladder's sources plus a cut's own. */
export type MotionSource = Source | "cut";

export interface MotionResult {
  /** on/off and the preset stored at the level in force (the Segmented shows it) */
  setting: EffectSetting;
  /** the zoom in whole %: strength × 12 / 100 × the part factor (× the camera's, on a cut); 0 when off */
  zoomPct: number;
  source: MotionSource;
  /** the level has its own value (the source line offers ↺ Reset) */
  own: boolean;
  /** "In and out · up to 6% on drops" (whole set, song), "In and out · 4%" (a section type, section, range),
   *  "Zoom in 4%" (a cut), "Motion off", "Mixed" */
  zoom: string;
  /** the source line: "From All drops: Medium", "From Whole set: Off",
   *  "Custom for Drop 2 · All drops: Low · ↺ Reset"; "" at the whole set */
  text: string;
  /** a range whose sections differ */
  mixed?: boolean;
  /** a section type with no value of its own whose songs set their own: "Some songs set their own Motion" */
  note?: string;
}

/** One more specific Motion setting under a level (the inline question names it and its value). */
export interface MotionBeneath {
  label: string;
  t: number;
  kind: Beneath["kind"] | "cut";
  value: EffectSetting;
}

interface MotionHere {
  setting: EffectSetting;
  /** the level the zoom comes from, when `setting` only sets other numbers (`inherit_zoom`) */
  zoomSetting?: EffectSetting;
  /** the section type there, for a zoom given in % per type; none: a drop, where a level says "up to" */
  part?: ZoomKind;
  factor: number;
  from: MotionSource;
  /** as a level: "Whole set", "All drops", "Song 2", "Drop 2", "Cut 47" */
  name: string;
}

/** A zoom given in %, not a strength (null: a strength). */
const givenPct = (s: EffectSetting, part: ZoomKind = "drop"): number | null => s.params?.zoom?.[part] ?? s.params?.zoom_pct ?? null;
/** The engine's owns_zoom: false for a level that only sets other numbers. */
const ownsZoom = (s: EffectSetting) => !s.inherit_zoom || s.params?.zoom != null || s.params?.zoom_pct != null;
/** `m`, with its zoom taken from `next` when it has none of its own. */
const withZoomOf = (m: MotionHere, next: MotionHere): MotionHere => (ownsZoom(m.setting) ? m : { ...m, zoomSetting: next.zoomSetting ?? next.setting });

const LADDER: MotionSource[] = ["cut", "section", "kind", "song", "set"];
const mid = (x: { start: number; end: number }) => (x.start + x.end) / 2;
const factorOf = (part: EffectivePart | undefined) => (part ? (PART_FACTOR[part.kind] ?? OUTSIDE_FACTOR) : OUTSIDE_FACTOR);

/** The last section override inside `p` holding Motion (the engine: the last override of a part wins). */
const partMotion = (fx: EffectSettings, a: Data, p: EffectivePart): EffectSetting | null =>
  [...fx.parts].reverse().find((o) => o.effects.motion != null && owner(a.parts, o.t) === p)?.effects.motion ?? null;
/** The last song setting inside `song`. */
const songMotion = (fx: EffectSettings, a: Data, song: EffectiveSong): EffectSetting | null =>
  [...fx.songs].reverse().find((o) => owner(a.songs, o.t) === song)?.motion ?? null;

/**
 * The engine's motion_at for a point in `part` / `song`, starting below `after` (null: from the top;
 * "section": what a section falls back to on ↺ Reset). `cut` is the cut's own Motion, if any. The factor
 * is the part's whatever the level.
 */
function motionHere(fx: EffectSettings, a: Data, part: EffectivePart | undefined, song: EffectiveSong | undefined, after: MotionSource | null, cut?: EffectSetting | null, cutName = "Cut"): MotionHere {
  const allow = (l: MotionSource) => after == null || LADDER.indexOf(l) > LADDER.indexOf(after);
  const at = { factor: factorOf(part), part: part?.kind ?? ("other" as const) };
  const below = (m: MotionHere) => (ownsZoom(m.setting) ? m : withZoomOf(m, motionHere(fx, a, part, song, m.from)));
  if (allow("cut") && cut != null) return below({ ...at, setting: cut, from: "cut", name: cutName });
  if (part) {
    const o = allow("section") ? partMotion(fx, a, part) : null;
    if (o) return below({ ...at, setting: o, from: "section", name: sectionName(part, a) });
    const k = allow("kind") ? fx.kinds[part.kind] : undefined;
    if (k) return below({ ...at, setting: k, from: "kind", name: kindName(part.kind) });
  }
  const so = allow("song") && song ? songMotion(fx, a, song) : null;
  if (so && song) return below({ ...at, setting: so, from: "song", name: songLabel(a, song) });
  return { ...at, setting: fx.motion, from: "set", name: "Whole set" };
}

/**
 * Motion's settings at a level, for its numbers (lib/motionNumbers): its own, the ones under it (most specific first,
 * the whole set last) and the one section type it covers (null: every type). A cut or a section is read at its middle.
 */
export function motionChain(level: Exclude<Level, { kind: "range" }>, fx: EffectSettings, a: Data, edit: Shots | null): { own: EffectSetting | null; below: EffectSetting[]; kind: ZoomKind | null } {
  const under = (part: EffectivePart | undefined, song: EffectiveSong | undefined) =>
    [part ? fx.kinds[part.kind] : null, song ? songMotion(fx, a, song) : null, fx.motion].filter((x): x is EffectSetting => x != null);
  switch (level.kind) {
    case "set":
      return { own: fx.motion, below: [], kind: null };
    case "kind":
      return { own: fx.kinds[level.part] ?? null, below: [fx.motion], kind: level.part };
    case "song": {
      const song = a.songs.find((x) => x.id === level.songId);
      return { own: song ? songMotion(fx, a, song) : null, below: [fx.motion], kind: null };
    }
    case "section": {
      const p = partById(a, level.partId);
      return { own: p ? partMotion(fx, a, p) : null, below: under(p, p && owner(a.songs, mid(p))), kind: p?.kind ?? "other" };
    }
    case "cut": {
      const shot = edit ? shotAtT(edit.shots, level.t) : null;
      const m = shot ? mid(shot) : level.t;
      const p = owner(a.parts, m);
      const section = p ? partMotion(fx, a, p) : null;
      return { own: shot?.motion ?? null, below: [...(section ? [section] : []), ...under(p, owner(a.songs, m))], kind: p?.kind ?? "other" };
    }
  }
}

/** The engine's motion_at: a cut's Motion (at its midpoint), the factor its strength is scaled by and the level it came from. */
export function motionAt(shot: Pick<Shot, "start" | "end" | "motion">, fx: EffectSettings, a: Data): { setting: EffectSetting; factor: number; level: MotionSource } {
  const m = mid(shot);
  const r = motionHere(fx, a, owner(a.parts, m), owner(a.songs, m), null, shot.motion);
  return { setting: r.setting, factor: r.factor, level: r.from };
}

/** The zoom amount z the engine places on this cut (0 when Motion is off there or its camera is set to Off). */
export function motionZoom(shot: Pick<Shot, "start" | "end" | "motion" | "camera_id">, fx: EffectSettings, a: Data, cams?: CamZoom | null): number {
  const m = mid(shot);
  return zoomOf(motionHere(fx, a, owner(a.parts, m), owner(a.songs, m), null, shot.motion)) * camOf(shot, cams);
}

/** What a level zooms, 0–0.3: the % it is given, or strength × 12 % × factor. 0 when Motion or its zoom's level is off. */
function zoomOf(m: MotionHere): number {
  const z = m.zoomSetting ?? m.setting;
  if (!m.setting.on || !z.on) return 0;
  const given = givenPct(z, m.part);
  return given != null ? given / 100 : (z.intensity / 100) * MOTION_MAX * m.factor;
}
/** on with a zoom of 0 zooms nothing, and the words say so */
const active = (m: MotionHere) => zoomOf(m) > 0;
/** in %: a given one to the half, a strength's to the whole */
const zoomPctOf = (m: MotionHere, cam = 1) => {
  const pct = zoomOf(m) * 100 * cam;
  return isGiven(m) ? Math.round(pct * 2) / 2 : Math.round(pct);
};
const isGiven = (m: MotionHere) => givenPct(m.zoomSetting ?? m.setting, m.part) != null;
/** no zoom, but Motion does something else there (a shake, a pulse) */
const offWords = (m: MotionHere) => (m.setting.on && isGiven(m) ? "No zoom" : "Motion off");
/** "6%", or "under 1%" when there is a zoom that rounds to nothing */
/**
 * Motion runs at an even speed, so a level's percent is what an 8-beat cut zooms (a 4-beat cut zooms half
 * that, a 16-beat cut twice): said with the number, briefly.
 */
export const PER_8_BEATS = " per 8 beats";
const pctWords = (pct: number, m: MotionHere, cam = 1) => (pct === 0 && zoomOf(m) * cam > 0 ? "under 1%" : `${pct}%`);
const CAM_OFF = "No zoom · camera set to Off";

/**
 * The Motion row's words for one cut: what it zooms and where that comes from ("Zoom in 6% · from All
 * drops", "Motion off · from Song 2", "Zoom in 2% · this cut's own").
 */
export function cutMotionLine(shot: Pick<Shot, "start" | "end" | "motion" | "camera_id">, fx: EffectSettings, a: Data, dir: "in" | "out" = "in", cams?: CamZoom | null): string {
  const m = mid(shot);
  const here = motionHere(fx, a, owner(a.parts, m), owner(a.songs, m), null, shot.motion);
  const cam = camOf(shot, cams);
  if (active(here) && cam <= 0) return CAM_OFF;
  const what = !active(here) ? offWords(here) : `Zoom ${dir} ${pctWords(zoomPctOf(here, cam), here, cam)}`;
  return here.from === "cut" ? `${what} · this cut's own` : `${what} · from ${here.name}`;
}

/** How a level's zoom line reads: whole set and song "up to N% on drops", a stretch of cuts "In and out", one cut its own direction. */
type Shown = "upTo" | "many" | "cut";

/** A level's result. */
function motionResult(m: MotionHere, own: { levelName: string; next: MotionHere } | null, shown: Shown, dir: "in" | "out" = "in", cam = 1): MotionResult {
  const at: MotionHere = shown === "upTo" ? { ...m, factor: 1, part: "drop" } : m;
  const c = shown === "cut" ? cam : 1;
  const zoomPct = zoomPctOf(at, c);
  const live = active(at);
  const pct = pctWords(zoomPct, at, c) + (isGiven(at) ? "" : PER_8_BEATS); // a given % is the whole cut's
  const zoom = !live
    ? offWords(at)
    : shown === "upTo"
      ? `In and out · up to ${pct} on drops`
      : shown === "many"
        ? `In and out · ${pct}`
        : c <= 0
          ? CAM_OFF
          : `Zoom ${dir} ${pct}`;
  const text = own ? customLine(own.levelName, own.next, presetName(own.next.setting)) : `From ${m.name}: ${presetName(m.setting)}`;
  return { setting: { ...m.setting }, zoomPct, source: m.from, own: own != null, zoom, text };
}

/** A section shows the value at its midpoint (where an override keyed inside it, or its song, is found). */
const sectionHere = (fx: EffectSettings, a: Data, p: EffectivePart, after: MotionSource | null = null) => motionHere(fx, a, p, owner(a.songs, mid(p)), after);

function sectionMotion(fx: EffectSettings, a: Data, p: EffectivePart): MotionResult {
  const m = sectionHere(fx, a, p);
  return m.from === "section" ? motionResult(m, { levelName: sectionName(p, a), next: sectionHere(fx, a, p, "section") }, "many") : motionResult(m, null, "many");
}

/** Whether a song with its own Motion holds a section of this kind. */
const songsSetOwnMotion = (k: PartKind, fx: EffectSettings, a: Data) =>
  a.parts.some((p) => {
    if (p.kind !== k) return false;
    const song = owner(a.songs, mid(p));
    return song != null && songMotion(fx, a, song) != null;
  });

/**
 * The Motion a level shows and where it comes from: the preset in force there (Off / Low / Medium / High)
 * and its zoom. Whole set and song read "In and out · up to N% on drops"; a section type, section and
 * range "In and out · N%" (N: the preset × the part's factor); a cut its own direction, × its camera's
 * zoom (`cams`). A section type with nothing stored shows the whole set's preset (no song context at a
 * kind). A level with its own value reads "Custom for … · {next level}: {its preset} · ↺ Reset".
 */
export function effectiveMotion(level: Level, fx: EffectSettings, a: Data, edit: Shots | null, cams?: CamZoom | null): MotionResult {
  const set: MotionHere = { setting: fx.motion, factor: 1, from: "set", name: "Whole set" };
  switch (level.kind) {
    case "set":
      return { ...motionResult(set, null, "upTo"), text: "" };
    case "kind": {
      const k = level.part;
      const next: MotionHere = { ...set, factor: PART_FACTOR[k], part: k };
      const own = fx.kinds[k];
      if (own) return motionResult(withZoomOf({ setting: own, factor: PART_FACTOR[k], part: k, from: "kind", name: kindName(k) }, next), { levelName: `all ${kindPlural(k)}`, next }, "many");
      const r = motionResult(next, null, "many");
      return songsSetOwnMotion(k, fx, a) ? { ...r, note: "Some songs set their own Motion" } : r;
    }
    case "song": {
      const song = a.songs.find((x) => x.id === level.songId);
      const own = song ? songMotion(fx, a, song) : null;
      if (own && song) return motionResult(withZoomOf({ setting: own, factor: 1, from: "song", name: songLabel(a, song) }, set), { levelName: songLabel(a, song), next: set }, "upTo");
      return motionResult(set, null, "upTo");
    }
    case "section": {
      const p = partById(a, level.partId);
      return p ? sectionMotion(fx, a, p) : motionResult(set, null, "upTo");
    }
    case "cut": {
      const shot = edit ? shotAtT(edit.shots, level.t) : null;
      const m = shot ? mid(shot) : level.t;
      const part = shot ? owner(a.parts, m) : containing(a.parts, m);
      const song = shot ? owner(a.songs, m) : containing(a.songs, m);
      const here = motionHere(fx, a, part, song, null, shot?.motion, shot && edit ? cutLabel(shot, edit) : "Cut");
      const dir = motionDirection(shot) ?? "in"; // a cut's own direction; levels above describe strength
      const cam = camOf(shot, cams);
      if (here.from !== "cut") return motionResult(here, null, "cut", dir, cam);
      return motionResult(here, { levelName: here.name, next: motionHere(fx, a, part, song, "cut") }, "cut", dir, cam);
    }
    case "range": {
      const parts = rangeTargets(level, a);
      if (!parts.length) return effectiveMotion({ kind: "cut", t: Math.min(level.start, level.end) }, fx, a, null, cams);
      const all = parts.map((p) => motionResult(sectionHere(fx, a, p), null, "many"));
      const first = all[0];
      const same = (x: MotionResult) => x.setting.on === first.setting.on && x.setting.intensity === first.setting.intensity && JSON.stringify(x.setting.params ?? null) === JSON.stringify(first.setting.params ?? null);
      if (!all.every(same)) return { ...first, source: "section", zoom: "Mixed", text: "Mixed", mixed: true };
      // one preset over section types of different factors: its zoom runs from the smallest to the biggest
      const pcts = all.map((x) => x.zoomPct);
      const lo = Math.min(...pcts);
      const hi = Math.max(...pcts);
      const zoom = lo === hi || first.zoom === "Motion off" ? first.zoom : `In and out · ${lo}–${hi}%${first.zoom.endsWith(PER_8_BEATS) ? PER_8_BEATS : ""}`;
      if (all.every((x) => x.text === first.text)) return { ...first, zoomPct: hi, zoom };
      const several = { ...sectionHere(fx, a, parts[0]), from: "section" as const, name: "several levels" };
      return { ...motionResult(several, null, "many"), zoomPct: hi, zoom };
    }
  }
}

/**
 * The more specific Motion settings a change at `level` would not reach (they keep winning): under the
 * whole set every section type, song, section and cut with its own; under a section type its sections
 * and cuts; under a song its section types, sections and cuts; under a section or a range its cuts.
 * A cut belongs where its midpoint is (the engine's rule).
 */
export function motionBeneath(level: Level, fx: EffectSettings, a: Data, edit: Shots | null): MotionBeneath[] {
  const withSong = level.kind !== "song";
  const sections = (parts: EffectivePart[]): MotionBeneath[] =>
    parts.flatMap((p) => {
      const o = partMotion(fx, a, p);
      return o ? [{ label: sectionName(p, a, withSong), t: p.start, kind: "section" as const, value: o }] : [];
    });
  const kinds = (parts: EffectivePart[]): MotionBeneath[] => {
    const seen = new Set<PartKind>();
    const out: MotionBeneath[] = [];
    for (const p of parts) {
      if (seen.has(p.kind)) continue;
      seen.add(p.kind);
      const k = fx.kinds[p.kind];
      if (k) out.push({ label: kindName(p.kind), t: p.start, kind: "kindOf", value: k });
    }
    return out;
  };
  const cuts = (inside: (m: number) => boolean): MotionBeneath[] =>
    edit
      ? edit.shots.flatMap((s) => (s.motion != null && inside(mid(s)) ? [{ label: cutLabel(s, edit), t: s.start, kind: "cut" as const, value: s.motion }] : []))
      : [];
  const inParts = (parts: EffectivePart[]) => (m: number) => {
    const p = owner(a.parts, m);
    return p != null && parts.includes(p);
  };
  switch (level.kind) {
    case "set": {
      const songs = a.songs.flatMap((x) => {
        const o = songMotion(fx, a, x);
        return o ? [{ label: songLabel(a, x), t: x.start, kind: "song" as const, value: o }] : [];
      });
      return [...kinds(a.parts), ...songs, ...sections(a.parts), ...cuts(() => true)];
    }
    case "kind": {
      const parts = a.parts.filter((p) => p.kind === level.part);
      return [...sections(parts), ...cuts(inParts(parts))];
    }
    case "song": {
      const song = a.songs.find((x) => x.id === level.songId);
      if (!song) return [];
      const inSong = a.parts.filter((p) => songOf(a, p)?.id === level.songId);
      return [...kinds(inSong), ...sections(inSong), ...cuts((m) => owner(a.songs, m) === song)];
    }
    case "section": {
      const p = partById(a, level.partId);
      return p ? cuts(inParts([p])) : [];
    }
    case "range":
      return cuts(inParts(rangeTargets(level, a)));
    case "cut":
      return [];
  }
}

/** Where the Motion step draws the accent custom dot: songs, sections and cuts with their own Motion. */
export function motionMarks(fx: EffectSettings, edit: Shots | null, a: Data): CustomMark[] {
  const out = new Map<string, CustomMark>();
  const add = (m: CustomMark) => out.set(`${m.level}:${m.t}`, m);
  for (const o of fx.parts) {
    const p = o.effects.motion != null ? owner(a.parts, o.t) : undefined;
    if (p) add({ t: p.start, level: "section" });
  }
  for (const o of fx.songs) {
    const song = owner(a.songs, o.t);
    if (song) add({ t: song.start, level: "song" });
  }
  for (const sh of edit?.shots ?? []) if (sh.motion != null) add({ t: sh.start, level: "cut" });
  return [...out.values()].sort((x, y) => x.t - y.t);
}

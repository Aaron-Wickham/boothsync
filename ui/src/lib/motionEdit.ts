/**
 * The changes the Motion panel sends at each level of the ladder, and the inline question a change asks
 * when more specific Motion sits beneath it (mirrors cutsEdit.ts). Pure. A change is one settings patch
 * plus the cuts whose own Motion it clears (`set_motion` null ops), sent as one undo step. `cover` is
 * the answer "Change it / them too": the broad value goes in and the more specific values it would not
 * reach are cleared. Without `cover` only the broad value is sent. ↺ Reset (null) never clears beneath.
 */
import type { AnalysisData, Edit, EffectSetting, EffectSettings, EffectSettingsPatch, PartEffects, PartKind, ShotOp, SongEffects } from "../api/types";
import type { Question } from "./cutsEdit";
import { rangeTargets, type Level, type MotionBeneath } from "./ladder";
import { presetName } from "./motionPresets";
import { partSong } from "./songMap";

type Data = Pick<AnalysisData, "songs" | "parts" | "drops">;
type Shots = Pick<Edit, "shots">;
type Span = { start: number; end: number };

const EPS = 1e-6;
const within = (t: number, x: Span) => t >= x.start - EPS && t < x.end - EPS;
const mid = (x: Span) => (x.start + x.end) / 2;

/** What the panel sends: the settings patch (PATCH /edit/effects) and the cut times to clear with `cutMotionOp(t, null)`. */
export interface MotionChange {
  patch: EffectSettingsPatch;
  cuts: number[];
}

// ---- lists --------------------------------------------------------------------------------------------

/**
 * The section overrides with `part`'s Motion set (null clears it). A new override is keyed at the
 * section's midpoint (moving its start on the Drops step cannot hand it to the neighbour); an existing
 * one keeps its t. Several inside the section merge into one, later ones winning (the engine's rule).
 */
export function withPartMotion(list: PartEffects[], part: Span, setting: EffectSetting | null): PartEffects[] {
  const mine = list.filter((o) => within(o.t, part));
  const rest = list.filter((o) => !within(o.t, part));
  const effects: PartEffects["effects"] = {};
  for (const o of mine) Object.assign(effects, o.effects);
  if (setting == null) delete effects.motion;
  else effects.motion = setting;
  const merged = Object.keys(effects).length ? [{ t: mine[0]?.t ?? mid(part), effects }] : [];
  return [...rest, ...merged].sort((a, b) => a.t - b.t);
}

/** The song settings with `song`'s Motion set (null clears it); keyed like `withPartMotion`. */
export function withSongMotion(list: SongEffects[], song: Span, setting: EffectSetting | null): SongEffects[] {
  const mine = list.filter((o) => within(o.t, song));
  const rest = list.filter((o) => !within(o.t, song));
  const merged = setting == null ? [] : [{ t: mine[0]?.t ?? mid(song), motion: setting }];
  return [...rest, ...merged].sort((a, b) => a.t - b.t);
}

/** The section-type settings with `kind`'s Motion set (null clears it). */
export function withKindMotion(kinds: EffectSettings["kinds"], kind: PartKind, setting: EffectSetting | null): EffectSettings["kinds"] {
  const out = { ...kinds };
  if (setting == null) delete out[kind];
  else out[kind] = setting;
  return out;
}

/**
 * Motion taken off every section override inside `items` (null: all of them), and the midpoints of the
 * cuts inside `items` with their own Motion (a cut belongs where its midpoint is).
 */
export function clearMotionIn(fx: EffectSettings, edit: Shots | null, items: Span[] | null): { parts: PartEffects[]; cuts: number[] } {
  const hit = (t: number) => items == null || items.some((x) => within(t, x));
  const parts = fx.parts.flatMap((o) => {
    if (!hit(o.t) || o.effects.motion == null) return [o];
    const effects = { ...o.effects };
    delete effects.motion;
    return Object.keys(effects).length ? [{ ...o, effects }] : [];
  });
  const cuts = (edit?.shots ?? []).filter((s) => s.motion != null && hit(mid(s))).map(mid);
  return { parts, cuts };
}

/** One cut's own Motion (null: back to the settings). The engine locks the cut. */
export const cutMotionOp = (t: number, motion: EffectSetting | null): ShotOp => ({ op: "set_motion", t, motion });

// ---- levels -------------------------------------------------------------------------------------------

/** The whole set's Motion. Change them too clears every section type, song, section and cut. */
export function setMotionChange(fx: EffectSettings, _a: Data, edit: Shots | null, setting: EffectSetting, cover: boolean): MotionChange {
  if (!cover) return { patch: { motion: setting }, cuts: [] };
  const c = clearMotionIn(fx, edit, null);
  return { patch: { motion: setting, kinds: {}, songs: [], parts: c.parts }, cuts: c.cuts };
}

/** A section type's Motion (null: ↺ Reset). Change them too clears its sections and cuts. */
export function kindMotionChange(fx: EffectSettings, a: Data, edit: Shots | null, kind: PartKind, setting: EffectSetting | null, cover: boolean): MotionChange {
  const patch: EffectSettingsPatch = { kinds: withKindMotion(fx.kinds, kind, setting) };
  if (!cover || setting == null) return { patch, cuts: [] };
  const c = clearMotionIn(fx, edit, a.parts.filter((p) => p.kind === kind));
  return { patch: { ...patch, parts: c.parts }, cuts: c.cuts };
}

/**
 * A song's Motion (null: ↺ Reset). Change them too clears the song's sections and cuts, and the
 * section types it holds: a section type's Motion wins over a song's and is shared by every song,
 * so it goes everywhere (the question's button says so).
 */
export function songMotionChange(fx: EffectSettings, a: Data, edit: Shots | null, songId: string, setting: EffectSetting | null, cover: boolean): MotionChange {
  const song = a.songs.find((x) => x.id === songId);
  if (!song) return { patch: {}, cuts: [] };
  const patch: EffectSettingsPatch = { songs: withSongMotion(fx.songs, song, setting) };
  if (!cover || setting == null) return { patch, cuts: [] };
  const c = clearMotionIn(fx, edit, [song]);
  const held = new Set(a.parts.filter((p) => partSong(a as AnalysisData, p)?.song.id === songId).map((p) => p.kind));
  const kinds = Object.fromEntries(Object.entries(fx.kinds).filter(([k]) => !held.has(k as PartKind)));
  return { patch: { ...patch, parts: c.parts, kinds }, cuts: c.cuts };
}

/** Sections' Motion, each its own override (null: ↺ Reset). Change them too clears their cuts. */
export function partsMotionChange(fx: EffectSettings, parts: Span[], edit: Shots | null, setting: EffectSetting | null, cover: boolean): MotionChange {
  let list = fx.parts;
  for (const p of parts) list = withPartMotion(list, p, setting);
  const cuts = cover && setting != null ? clearMotionIn(fx, edit, parts).cuts : [];
  return { patch: { parts: list }, cuts };
}

export function sectionMotionChange(fx: EffectSettings, a: Data, edit: Shots | null, partId: string, setting: EffectSetting | null, cover: boolean): MotionChange {
  const p = a.parts.find((x) => x.id === partId);
  return p ? partsMotionChange(fx, [p], edit, setting, cover) : { patch: {}, cuts: [] };
}

/** A range writes to every section it covers ("Applies to 3 sections"). */
export const rangeMotionChange = (fx: EffectSettings, a: Data, edit: Shots | null, range: Span, setting: EffectSetting | null, cover: boolean): MotionChange =>
  partsMotionChange(fx, rangeTargets(range, a), edit, setting, cover);

// ---- the inline question ------------------------------------------------------------------------------

const possessive = (label: string) => (label.endsWith("s") ? `${label}'` : `${label}'s`);

const NOUN: Record<MotionBeneath["kind"], string> = { section: "sections", cut: "cuts", song: "songs", kindOf: "section types" };

/**
 * The inline question for Motion a change would not reach (null: none, send at once). Under a song a
 * section type's Motion wins and is shared by every song: the question says so, and so does its button.
 */
export function motionQuestion(beneath: MotionBeneath[], at?: Level): Question | null {
  if (!beneath.length) return null;
  const kindUnderSong = at?.kind === "song" && beneath.some((b) => b.kind === "kindOf");
  if (beneath.length === 1) {
    const b = beneath[0];
    // a section type is many ("All drops have their own")
    const many = b.kind === "kindOf";
    const own = `${b.label} ${many ? "have their" : "has its"} own Motion (${presetName(b.value)}), which wins over`;
    const keep = many ? "Keep theirs" : `Keep ${possessive(b.label)}`;
    if (kindUnderSong) return { text: `${own} a song's setting.`, change: `Change ${b.label.toLowerCase()} too, in every song`, keep };
    return { text: `${own} this.`, change: many ? "Change them too" : "Change it too", keep };
  }
  if (kindUnderSong)
    return { text: `${beneath.length} settings below have their own Motion. Section types win over a song's setting.`, change: "Change the section types too, in every song", keep: "Keep theirs" };
  const kinds = new Set(beneath.map((b) => b.kind));
  const noun = kinds.size > 1 ? "settings below" : NOUN[beneath[0].kind];
  return { text: `${beneath.length} ${noun} have their own Motion.`, change: "Change them too", keep: "Keep theirs" };
}

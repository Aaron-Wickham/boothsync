/**
 * The Drops step's walk through the analysis (Phase 4a, calls 3 and 4): the drops BoothSync found (to
 * confirm), its unsure guesses (Maybe: make it a drop or not), and the counts the strip and the step
 * bar show. Pure helpers over the effective analysis.
 */
import type { AnalysisData, DropConfidence, DropKind, EffectiveDrop } from "../api/types";

export type DropsTab = "found" | "maybe" | "missed";

export interface DropsProgress {
  /** visible drops */
  found: number;
  /** of those, confirmed by ear */
  confirmed: number;
  /** BoothSync's unsure guesses: possible drops (dismissed ones too) and the ones made a drop */
  maybe: number;
  /** possible drops not yet answered (not dismissed) */
  maybeLeft: number;
  /** "bass gets big with no drop marked" moments */
  missed: number;
  /** every found drop answered (a yes keeps it confirmed, a no removes it); the suggestions are optional */
  done: boolean;
}

type Drops = Pick<AnalysisData, "drops"> & { missed?: AnalysisData["missed"] };

const CONFIDENCE: Record<DropConfidence, number> = { high: 0, medium: 1, low: 2 };
const KIND: Record<DropKind, number> = { full: 0, bass_only: 1, kick_only: 2 };

/** The visible drops, in time order. */
export const foundList = (a: Drops): EffectiveDrop[] => a.drops.filter((d) => d.visible).sort((x, y) => x.t - y.t);

/** Possible drops not marked "not a drop", most likely first: the engine's score, then confidence, kind and time. */
export const maybeList = (a: Drops): EffectiveDrop[] =>
  a.drops
    .filter((d) => !d.visible && !d.dismissed)
    .sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || CONFIDENCE[x.confidence] - CONFIDENCE[y.confidence] || KIND[x.kind] - KIND[y.kind] || x.t - y.t);

/** A maybe this likely (engine Drop.score) is offered in "Make the likely ones drops". */
export const LIKELY = 0.6;
/** ... and one under this in "Mark the unlikely ones not drops". */
export const UNLIKELY = 0.3;
export type Likelihood = "Likely a drop" | "Could be" | "Unlikely";
/** How likely a maybe is, in words (null: an analysis made before scores). */
export function likelihood(d: EffectiveDrop): Likelihood | null {
  if (d.score === undefined || d.score === null) return null;
  return d.score >= LIKELY ? "Likely a drop" : d.score < UNLIKELY ? "Unlikely" : "Could be";
}
/** What BoothSync heard there, in a few words (the sound, not the verdict). */
export const likelihoodWhy = (d: EffectiveDrop) =>
  d.kind === "full" ? "the kick and bass come back" : d.kind === "bass_only" ? "the bass comes back, the kick doesn't" : "the kick comes back, the bass doesn't";

export function dropsProgress(a: Drops): DropsProgress {
  const found = a.drops.filter((d) => d.visible);
  const confirmed = found.filter((d) => d.confirmed).length;
  const possible = a.drops.filter((d) => !d.visible);
  const maybeLeft = possible.filter((d) => !d.dismissed).length;
  const maybe = possible.length + found.filter((d) => d.promoted).length;
  return { found: found.length, confirmed, maybe, maybeLeft, missed: a.missed?.length ?? 0, done: confirmed === found.length };
}

/** What the step bar, the strip and the song map count on Drops: the drops still waiting for a yes or no. */
export const dropsTodo = (p: DropsProgress) => p.found - p.confirmed;

/**
 * Suggestions, for after every drop is checked: the possible drops nobody has said no to (BoothSync's
 * unsure guesses, and the ones a track's file passed over), most likely first. A possible drop the
 * user said isn't one is not offered again.
 */
export const suggestionList = (a: Drops): EffectiveDrop[] =>
  a.drops
    .filter((d) => !d.visible && (!d.dismissed || d.from_file))
    .sort((x, y) => (y.score ?? 0) - (x.score ?? 0) || CONFIDENCE[x.confidence] - CONFIDENCE[y.confidence] || x.t - y.t);

/**
 * Everything the Drops panel's "Anything missed?" walk still offers, in its order: the suggestions above,
 * then the bass jumps no suggestion sits on. One source (audit U12): the panel's "Suggestions · {n} left"
 * and the transport's "Suggestions {n}" chip both count this list.
 */
export function openSuggestions(a: Drops): { t: number; drop: EffectiveDrop | null }[] {
  const possible = suggestionList(a).map((d) => ({ t: d.t, drop: d as EffectiveDrop | null }));
  const jumps = (a.missed ?? []).filter((m) => !possible.some((p) => Math.abs(p.t - m.t) < 1)).map((m) => ({ t: m.t, drop: null }));
  // the unlikely ones last, after the bass jumps: the panel keeps them behind "Show N unlikely"
  const low = possible.filter(isUnlikely);
  return [...possible.filter((p) => !isUnlikely(p)), ...jumps, ...low];
}

/** A suggestion BoothSync thinks unlikely (a possible drop scored under UNLIKELY; never a bass jump). */
export const isUnlikely = (sg: { drop: EffectiveDrop | null }) => !!sg.drop && likelihood(sg.drop) === "Unlikely";

/** The next index from `i` in `dir`, wrapping; -1 on an empty list. */
export function nextIndex<T>(list: readonly T[], i: number, dir: 1 | -1): number {
  const n = list.length;
  if (!n) return -1;
  return (((i + dir) % n) + n) % n;
}

/** The next unconfirmed drop after `i`, wrapping, never `i` itself; -1 when there is none. */
export function nextUnconfirmed(list: readonly EffectiveDrop[], i: number): number {
  const n = list.length;
  for (let k = 1; k < n; k++) {
    const j = (i + k) % n;
    if (!list[j].confirmed) return j;
  }
  return -1;
}

/** "Maybe {i} of {maybe}": the answered ones count first, so the number moves on as you check. */
export const maybePosition = (p: Pick<DropsProgress, "maybe" | "maybeLeft">, index: number) => p.maybe - p.maybeLeft + index + 1;

/** BoothSync isn't sure of this drop (the map's unsure flags). */
const unsure = (d: EffectiveDrop) => d.off_downbeat || !d.timed || d.beat_unsure || d.phase_contested;

export type DropStatus = "Confirmed" | "Needs a listen" | "Found";

export const dropStatus = (d: EffectiveDrop): DropStatus => (d.confirmed ? "Confirmed" : unsure(d) ? "Needs a listen" : "Found");

/** The first reason chip of an unconfirmed, unsure drop; null otherwise. */
export function unsureChip(d: EffectiveDrop): string | null {
  if (d.confirmed) return null;
  if (d.beat_unsure) return "Not sure: the beat is unclear just before it";
  if (!d.timed) return "Not sure: BoothSync's timing is a guess";
  return null;
}

/** Found while anything is unconfirmed, else Maybe while any is left, else Missed one?. */
export const defaultTab = (p: DropsProgress): DropsTab => (p.confirmed < p.found ? "found" : p.maybeLeft > 0 ? "maybe" : "missed");

// ---- Where the Drops review was (feature 34): kept per project across step changes and reloads ----

import { readStored, writeNow } from "./storage";

/** `boothsync:drops-walk:{projectId}`; removing the project removes it (storage.ts PROJECT_KEYS). */
export const WALK_KEY = "boothsync:drops-walk:";

/** The Drops panel's place: the open card, the open suggestion, what was answered there, and the folds. */
export interface WalkPlace {
  /** the drop card open (its time) */
  at: number | null;
  /** the suggestion open in "Anything missed?" */
  sug: number | null;
  /** the suggestions answered (they stay in the list, faded) */
  answered: { t: number; label: "Added" | "Not a drop" }[];
  /** "Skip the rest" */
  skipped: boolean;
  /** the drop list shown again after every drop was checked */
  dropsOpen: boolean;
  /** "Show N unlikely": the unlikely suggestions shown in the walk too */
  unlikely: boolean;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The place kept for this project; null when none (or unreadable). */
export function readWalk(projectId: string): WalkPlace | null {
  const v = readStored(WALK_KEY + projectId);
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const answered = Array.isArray(o.answered)
    ? o.answered.flatMap((x) => {
        const r = x as Record<string, unknown> | null;
        const t = num(r?.t);
        return t !== null && (r?.label === "Added" || r?.label === "Not a drop") ? [{ t, label: r.label as "Added" | "Not a drop" }] : [];
      })
    : [];
  return { at: num(o.at), sug: num(o.sug), answered, skipped: o.skipped === true, dropsOpen: o.dropsOpen === true, unlikely: o.unlikely === true };
}

/** Keep the place (a click's change: written at once). */
export function saveWalk(projectId: string, place: WalkPlace): void {
  writeNow(WALK_KEY + projectId, place);
}

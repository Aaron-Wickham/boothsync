/**
 * Cuts' Looks: what each sets, which one the settings are, and the picture of its cuts. A Look is the whole set's
 * Energy, shot plan and Style switches, so it means the same on any project; the camera mix and the settings of
 * section types, songs and sections are not part of it. The user's own live in the engine (edit/looks.py).
 */
import type { EditSettings, LookSettings, SavedLook } from "../api/types";
import { BUILD_RAMP, KIND_RATE, planOf, rampSteps, scaleRate } from "./editPanel";

/** A Style switch the engine didn't send (an older one) is at its default. */
export const STYLE_DEFAULTS = { hero_drops: true, strobe: false, pace_from_energy: true, role_rules: true } as const;

/** The app's own (mirrors the engine's BUILTIN), so they show before, or without, the engine's list. */
export const LOOKS: (SavedLook & { line: string })[] = [
  { id: "smooth", name: "Smooth", line: "Long shots, gentle", builtin: true, settings: { ...STYLE_DEFAULTS, energy: 0.5, plan: "club" } },
  { id: "club", name: "Club", line: "Faster on drops", builtin: true, settings: { ...STYLE_DEFAULTS, energy: 1, plan: "club" } },
  { id: "hype", name: "Hype", line: "Fast, flips into drops", builtin: true, settings: { ...STYLE_DEFAULTS, energy: 2, plan: "crowd", strobe: true } },
  { id: "dj", name: "DJ focus", line: "Mostly on the DJ", builtin: true, settings: { ...STYLE_DEFAULTS, energy: 1, plan: "dj" } },
];

/** The line under a Look's name: the app's own say what they do. */
export const lookLine = (l: SavedLook): string => LOOKS.find((x) => x.id === l.id)?.line ?? "Your own";

/** Where the six settings are: a project's cut settings, or what new projects start with. */
type LookPart = EditSettings | (Pick<EditSettings, "energy"> & Partial<LookSettings>);

/** The part of the cut settings a Look holds, whole: also exactly what applying one sends. */
export const lookSettings = (s: LookPart): LookSettings => ({
  energy: s.energy,
  plan: planOf(s),
  hero_drops: s.hero_drops ?? STYLE_DEFAULTS.hero_drops,
  strobe: s.strobe ?? STYLE_DEFAULTS.strobe,
  pace_from_energy: s.pace_from_energy ?? STYLE_DEFAULTS.pace_from_energy,
  role_rules: s.role_rules ?? STYLE_DEFAULTS.role_rules,
});

const KEYS = ["energy", "plan", "hero_drops", "strobe", "pace_from_energy", "role_rules"] as const;
/** The Look these settings are, or null when they are none's ("Custom"). */
export function lookOf<L extends Pick<SavedLook, "settings">>(s: LookPart, looks: L[]): L | null {
  const now = lookSettings(s);
  return looks.find((l) => KEYS.every((k) => l.settings[k] === now[k])) ?? null;
}

// ---- the picture: 64 beats of a song (a verse, a build, a drop) as these settings cut them ----

const VERSE = 16;
const BUILD = 16;
const DROP = 32;
/** which camera colours take turns under each plan (3 stands for the DJ's camera) */
const TURNS: Record<LookSettings["plan"], number[]> = { club: [1, 2, 3], crowd: [1, 2, 1, 3], dj: [3, 1, 3, 2], even: [1, 2, 3, 4] };
/** shot lengths around the pace while it follows the music */
const VARY = [1, 0.5, 1, 1.5];

export interface PatternShot {
  beats: number;
  /** a camera colour, 1 to 4 */
  cam: number;
}

/** Shots of about `rate` beats filling exactly `beats`. */
function fill(beats: number, rate: number, vary: boolean): number[] {
  const out: number[] = [];
  for (let left = beats, i = 0; left > 0; i++) {
    const n = Math.min(left, Math.max(1, vary ? Math.round(rate * VARY[i % VARY.length]) : rate));
    out.push(n);
    left -= n;
  }
  return out;
}

export function lookPattern(s: LookSettings): PatternShot[] {
  const vary = s.pace_from_energy;
  const ramp = rampSteps(scaleRate(BUILD_RAMP[0], s.energy), scaleRate(BUILD_RAMP[1], s.energy));
  // a build speeds up; its last bar flips on every beat with "Strobe into drops"
  const flips = s.strobe ? 4 : 0;
  const build = [...fill(BUILD / 2, ramp[1], false), ...fill(BUILD / 2 - flips, ramp[2], false), ...Array<number>(flips).fill(1)];
  const rate = scaleRate(KIND_RATE.drop, s.energy);
  const opener = s.hero_drops ? Math.max(rate, 8) : 0;
  const before = [...fill(VERSE, scaleRate(KIND_RATE.verse, s.energy), vary), ...build];
  const after = [...(opener ? [opener] : []), ...fill(DROP - opener, rate, vary)];
  const turns = TURNS[s.plan];
  const out: PatternShot[] = [];
  let turn = 0;
  const next = () => turns[turn++ % turns.length];
  for (const beats of before) out.push({ beats, cam: next() });
  for (const [i, beats] of after.entries()) {
    let cam = i === 0 && opener ? 3 : next();
    // the same camera never follows itself
    if (cam === out[out.length - 1].cam) {
      if (i === 0 && opener) out[out.length - 1].cam = out[out.length - 2].cam === 1 ? 2 : 1;
      else cam = next();
    }
    out.push({ beats, cam });
  }
  return out;
}

// ---- the preview: where in the set it plays ----

/** seconds either side of the drop (or the playhead) */
export const PREVIEW_HALF_S = 4;

/** About 8 seconds around the drop nearest the playhead, or around the playhead in a set without drops, inside [0, end]. */
export function previewSpan(drops: { t: number }[], now: number, end: number): { start: number; end: number } {
  const at = drops.reduce<number | null>((best, d) => (d.t < end && (best === null || Math.abs(d.t - now) < Math.abs(best - now)) ? d.t : best), null) ?? now;
  const start = Math.max(0, Math.min(at - PREVIEW_HALF_S, end - 2 * PREVIEW_HALF_S));
  return { start, end: Math.min(end, start + 2 * PREVIEW_HALF_S) };
}

/** Pure helpers for the generator controls, the shot inspector and the part additions (UX spec: Edit panel, Copy). */
import type { Camera, CameraShare, CutKind, EditNote, EditView, PartOverride, PartRate, PartKind, Project, ShotPlan } from "../api/types";
import { formatDuration } from "./timecode";
import type { CoverageBlock } from "./timeline";

export const ENERGIES = [
  { value: 0.5, label: "Calmer" },
  { value: 1, label: "Normal" },
  { value: 2, label: "Faster" },
] as const;
export type Energy = (typeof ENERGIES)[number]["value"];

/** Shot plans (engine edit/plans.py): which camera roles each kind of section favours. */
export const PLANS = [
  { value: "club", label: "Standard", help: "The DJ in builds and verses, the decks while tracks blend. Drops open on the DJ, then the crowd leads." },
  { value: "crowd", label: "Crowd", help: "Like Standard, with more of the room and wide shots everywhere." },
  { value: "dj", label: "DJ", help: "Like Standard, with more of the DJ's face and hands everywhere." },
  { value: "even", label: "Even", help: "Every camera by the mix alone; the type of section doesn't change who's on." },
] as const;
export const planOf = (s: { plan?: ShotPlan }): ShotPlan => s.plan ?? "even";
export const planWord = (p: ShotPlan) => PLANS.find((x) => x.value === p)?.label ?? "Even";
export const energyWord = (e: number) => ENERGIES.find((x) => x.value === e)?.label ?? "Normal";

const EDGE_BEATS = { min: 2, max: 32 };
const clampBeats = (n: number) => Math.min(EDGE_BEATS.max, Math.max(EDGE_BEATS.min, Math.round(n)));
/** The engine's rates at Normal (cadence.RATE), divided by Energy. */
export const KIND_RATE: Record<PartKind, number> = { intro: 16, verse: 8, hook: 8, groove: 8, build: 16, drop: 4, breakdown: 16, outro: 16, mix: 16 };
/** A verse's shots average a little over that rate and a hook's a little under it (generate.KIND_LENGTHS): only at the
 * app's own rate, never at one the user set. */
export const KIND_LENGTHS: Partial<Record<PartKind, number>> = { verse: 1.15, hook: 0.85 };
/** What a section type's shots average, in beats, when nothing sets their rate. */
export const autoBeats = (kind: PartKind, energy: number) => Math.round(scaleRate(KIND_RATE[kind], energy) * (KIND_LENGTHS[kind] ?? 1));
/** Beats per shot outside any section, at Normal (cadence.RATE["outside"]). */
export const OUTSIDE_RATE = 16;
/** A build's default quarters, earliest first (cadence.BUILD_STEPS): the ramp 16 → 2. */
export const BUILD_STEPS = [16, 8, 4, 2];
export const BUILD_RAMP: [number, number] = [16, 2];

/** A kind, song or default rate with Energy applied (rate / energy, rounded, clipped 2–32). A section rate is never scaled. */
export const scaleRate = (rate: number, energy: number) => clampBeats(rate / energy);

/**
 * A build's four quarters from `start` to `end` beats per shot (cadence.ramp_steps): log2 of the rate
 * interpolated linearly and rounded, a tie going toward `end`. 16 → 2: 16, 8, 4, 2; 8 → 2: 8, 4, 4, 2.
 */
export function rampSteps(start: number, end: number): [number, number, number, number] {
  const a = Math.log2(start);
  const b = Math.log2(end);
  const out = [0, 1, 2, 3].map((q) => {
    const x = a + ((b - a) * q) / 3;
    const lo = Math.floor(x);
    const hi = Math.ceil(x);
    const e = Math.abs(x - lo - (hi - x)) < 1e-6 ? (b < a ? lo : hi) : Math.round(x);
    return 2 ** e;
  });
  return out as [number, number, number, number];
}

/** A kind's default at that Energy: beats per shot, or a build's ramp [start, end]. */
export const kindDefault = (kind: PartKind, energy: number): number | [number, number] =>
  kind === "build" ? [scaleRate(BUILD_RAMP[0], energy), scaleRate(BUILD_RAMP[1], energy)] : scaleRate(KIND_RATE[kind], energy);

/**
 * Whether a section type's own setting differs from what it would get anyway: a rate or a build ramp equal
 * to the default at this Energy, or a camera mix equal to the whole set's, is not a custom choice (picking
 * the default back clears the override; an override saved at the default reads as the default).
 */
export function kindOverrideIsCustom(
  kind: PartKind,
  energy: number,
  o: { rate?: number | null; ramp?: [number, number] | null; ratios?: Record<string, number> | null } | undefined,
  setRatios: Record<string, number>,
): boolean {
  if (!o) return false;
  const def = kindDefault(kind, energy);
  const rate = o.rate != null && o.rate !== (typeof def === "number" ? def : null);
  const ramp = o.ramp != null && !(Array.isArray(def) && o.ramp[0] === def[0] && o.ramp[1] === def[1]);
  const ratios = o.ratios != null && Object.keys(o.ratios).length > 0 && !sameRatios(o.ratios, setRatios);
  return rate || ramp || ratios;
}

const sameRatios = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => (a[k] ?? 0) === (b[k] ?? 0));
};

/** "Drops cut every {n} beats.": the drop rate at that Energy (Calmer 8, Normal 4, Faster 2). */
export const energyHelp = (e: number) => `Drops cut every ${clampBeats(KIND_RATE.drop / e)} beats.`;

/** The Auto help line under "Cut every". */
export function autoRateText(kind: PartKind, energy: number): string {
  if (kind === "build") {
    const [a, , , z] = BUILD_STEPS.map((n) => clampBeats(n / energy));
    return `Auto: ${a} to ${z}, faster toward the drop.`;
  }
  return `Auto: ${KIND_LENGTHS[kind] ? "about " : ""}${autoBeats(kind, energy)} beats at ${energyWord(energy)}.`;
}

export const PART_RATES: PartRate[] = [2, 4, 8, 16, 32];

const WHY: Record<CutKind, string> = {
  beat: "On the beat",
  kick: "On a kick, where the beat is unclear",
  drop: "Drop",
  start: "Start of the set",
  lock: "Next to a locked cut",
  hand: "You placed this cut",
  song: "Start of a song",
  handover: "The camera before ran out of picture",
  hold: "No camera has picture: a frame holds",
  continue: "Same camera, next file",
};
export const whyCut = (cut: CutKind) => WHY[cut];

// ---- camera mix ---------------------------------------------------------------------------------------

export const equalPercent = (n: number) => (n > 0 ? Math.round(100 / n) : 0);
export const mixTotal = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const clampPercent = (n: number) => Math.min(100, Math.max(0, Math.round(n / 5) * 5));
/** typed numbers keep their value (0..100, whole) */
export const clampTyped = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/** Blocks that are placed on the master (a sync result that isn't pending or manual-required): the footage the edit can use. */
export const placedBlocks = <B extends Pick<CoverageBlock, "status" | "offline">>(blocks: B[] | undefined): B[] =>
  (blocks ?? []).filter((b) => !b.offline && (b.status === "ok" || b.status === "needs_review" || b.status === "manual"));

/** How much of a cut a camera has footage for: "all", "part" (another camera fills the rest), or "none" (it
 * can't be this cut's camera: the engine would show another one throughout, so the pickers don't offer it). */
export function footageIn(blocks: CoverageBlock[] | undefined, s: { start: number; end: number }): "all" | "part" | "none" {
  const eps = 0.02; // as the engine's picture pass (boothsync.edit.picture SLIVER)
  const placed = placedBlocks(blocks).filter((b) => b.start < s.end - eps && b.end > s.start + eps).sort((a, b) => a.start - b.start);
  if (!placed.length) return "none";
  let reach = s.start;
  for (const b of placed) {
    if (b.start > reach + eps) return "part";
    reach = Math.max(reach, b.end);
  }
  return reach >= s.end - eps ? "all" : "part";
}

/** Fraction of [0, duration] a camera has footage for (overlapping blocks count once). */
export function coverageFraction(blocks: Pick<CoverageBlock, "start" | "end">[], duration: number): number {
  if (duration <= 0) return 0;
  const spans = blocks
    .map((b) => [Math.max(0, b.start), Math.min(duration, b.end)] as const)
    .filter(([a, b]) => b > a)
    .sort((x, y) => x[0] - y[0]);
  let covered = 0;
  let end = 0;
  for (const [a, b] of spans) {
    const from = Math.max(a, end);
    if (b > from) covered += b - from;
    end = Math.max(end, b);
  }
  return covered / duration;
}

/** The line under a mix row whose actual share is more than 5 pp off its target; first match wins. */
export function mixReason(s: CameraShare, c: { notes: EditNote[]; coverage: number; locks: boolean }): string | null {
  if (Math.abs(s.actual - s.target) * 100 <= 5) return null;
  const note = c.notes.find((n) => n.camera_id === s.camera_id);
  if (note) return note.text;
  if (c.coverage < 0.95) return `Has footage for ${Math.round(c.coverage * 100)}% of the set.`;
  if (s.target === 0) return "Used only where no other camera has footage.";
  if (c.locks) return "Locked cuts fix part of the mix.";
  return "Drops, and parts with no clear beat, pull it off target.";
}

// ---- part overrides -----------------------------------------------------------------------------------

const inside = (o: PartOverride, p: { start: number; end: number }) => o.t >= p.start - 1e-6 && o.t < p.end - 1e-6;
export const partOverrideAt = (list: PartOverride[], part: { start: number; end: number }): PartOverride | null => list.find((o) => inside(o, part)) ?? null;

/**
 * The override list with the part's override changed: `rate: null` or `ratios: null` clears that field,
 * and an override with neither is removed. A new one is keyed by the part's midpoint (a time inside it that survives its start moving).
 */
export function withPartOverride(list: PartOverride[], part: { start: number; end: number }, change: { rate?: PartRate | null; ratios?: Record<string, number> | null }): PartOverride[] {
  const cur = partOverrideAt(list, part) ?? { t: (part.start + part.end) / 2 };
  const next: PartOverride = { ...cur };
  if ("rate" in change) {
    if (change.rate == null) delete next.rate;
    else next.rate = change.rate;
  }
  if ("ratios" in change) {
    if (change.ratios == null) delete next.ratios;
    else next.ratios = change.ratios;
  }
  const empty = next.rate == null && next.ratios == null;
  const rest = list.filter((o) => o !== partOverrideAt(list, part));
  const at = list.indexOf(partOverrideAt(list, part) as PartOverride);
  if (empty) return rest;
  if (at < 0) return [...rest, next].sort((a, b) => a.t - b.t);
  return [...rest.slice(0, at), next, ...rest.slice(at)];
}

// ---- Generate edit: why it can't ----------------------------------------------------------------------

export interface AnalysisBrief {
  phase: string;
  pct: number | null;
}
export interface Block {
  text: string;
  /** offer "Go to Sync" */
  link: boolean;
}

/** Why Generate edit is disabled, as text; null when it can run. */
export function generateBlock(view: EditView, analysis: AnalysisBrief): Block | null {
  if (view.status !== "blocked") return null;
  if (view.blocked_reason === "no_synced_camera") return { text: "No camera is in time with the music yet.", link: true };
  const p = analysis.phase;
  if (p === "running") return { text: `Waiting for the music analysis${analysis.pct !== null ? ` (${analysis.pct}%)` : ""}.`, link: false };
  if (p === "queued" || p === "loading") return { text: "Music analysis is queued.", link: false };
  return { text: "Fix the music analysis in the song map first.", link: false };
}

// ---- cameras ------------------------------------------------------------------------------------------

/** Cameras with at least one placed recording (a sync result that isn't pending or manual-required). */
export function syncedCameras(project: Pick<Project, "cameras" | "sync">): Camera[] {
  return project.cameras.filter((c) => c.recordings.some((r) => ["ok", "needs_review", "manual"].includes(project.sync[r.id]?.status ?? "")));
}

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** "0:22:41" (a time in a sentence) */
export const clockWords = (t: number) => formatDuration(Math.floor(t + 1e-6));


/** A label inside a sentence: small letters, but DJ stays DJ ("Aim: at the DJ"). */
export const inSentence = (label: string): string => label.toLowerCase().replace(/\bdj\b/g, "DJ");

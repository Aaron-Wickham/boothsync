/**
 * Song map: pure helpers for the strip, the side panel and the keys (spec:
 * docs/superpowers/specs/2026-11-16-boothsync-ui-phase2a-ux.md). Everything here is computed from the
 * engine's effective analysis; nothing keeps the engine's ids (they change after every edit).
 */
import type {
  AnalysisData,
  AnalysisView,
  EffectiveDrop,
  EffectivePart,
  EffectiveSong,
  Grid,
  GridBeat,
  OverrideEntry,
  OverrideKey,
  PartKind,
  Span,
} from "../api/types";
import { runningPct } from "./jobs";
import { formatClock, formatDuration } from "./timecode";
import { timeToX, type View } from "./timeline";

/** Hit-testing radius for markers: half of `--hit-min`. Markers sit ~13 px apart at fit zoom. */
export const HIT_PX = 12;
/** `--hit-min` */
export const HIT_MIN_PX = 24;
/** Beat lines are drawn when one beat is at least `--sp-2` wide. */
export const BEAT_MIN_PX = 8;
/** Bar numbers are drawn when one bar is at least `--sp-6` wide. */
export const BAR_NUM_MIN_PX = 40;
/** Label padding each side (`--sp-2`). */
export const LABEL_PAD_PX = 8;
/** An override (and a selection) names a drop within this many beats (engine MATCH_BEATS). */
export const MATCH_BEATS = 2;
export const BEATS_PER_BAR = 4;
/** `A` plays from this many bars before the selected item. */
export const PREROLL_BARS = 2;
/** Rows in the To check list before "+{n} more". */
export const CHECK_ROWS = 6;
const EPS = 1e-6;

// ---- labels -------------------------------------------------------------------------------------------

const KIND_WORD: Record<PartKind, string> = {
  intro: "Intro", verse: "Verse", hook: "Hook", groove: "Groove", build: "Build", drop: "Drop", breakdown: "Breakdown", outro: "Outro", mix: "Mix",
};

export const kindWord = (k: PartKind) => KIND_WORD[k];
/** "Build", or the name the user gave it. */
export const partLabel = (p: Pick<EffectivePart, "kind" | "name">): string => p.name || KIND_WORD[p.kind];

/** Estimated width of a label (default `--fs-sm`, 12 px): 0.6 em per character (no layout in a canvas-free test DOM). */
export const textWidth = (text: string, fontPx = 12) => [...text].length * fontPx * 0.6;

/** The first candidate that fits `widthPx` with `--sp-2` padding each side, else "". */
export function fitLabel(widthPx: number, candidates: string[], fontPx = 12): string {
  for (const c of candidates) if (c && textWidth(c, fontPx) + 2 * LABEL_PAD_PX <= widthPx + EPS) return c;
  return "";
}

export const songName = (s: EffectiveSong, index: number) => s.name || `Song ${index + 1}`;

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** "140.0 BPM", or "139.1 to 142.9 BPM" when the values span more than 1 BPM. */
export function bpmText(values: number[], single?: number): string {
  if (!values.length) return single ? `${single.toFixed(1)} BPM` : "";
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  if (hi - lo > 1) return `${lo.toFixed(1)} to ${hi.toFixed(1)} BPM`;
  return `${(single || median(values)).toFixed(1)} BPM`;
}

const tempoIn = (g: Grid, a: number, b: number) => g.tempo.filter(([t]) => t >= a - EPS && t < b - EPS).map(([, bpm]) => bpm);

export const songBpmText = (g: Grid, s: EffectiveSong) => bpmText(tempoIn(g, s.start, s.end), s.bpm);

export type Energy = "low" | "medium" | "high";
/** Mean of `energy` over the bars [first, last]: < 0.34 low, < 0.67 medium, else high. */
export function energyLevel(energy: [number, number][], bars: [number, number] | null): Energy | null {
  if (!bars) return null;
  const v = energy.filter(([bar]) => bar >= bars[0] && bar <= bars[1]).map(([, e]) => e);
  if (!v.length) return null;
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  return mean < 0.34 ? "low" : mean < 0.67 ? "medium" : "high";
}

export const downbeats = (g: Grid): GridBeat[] => g.beats.filter((b) => b.beat_in_bar === 1 && b.bar >= 1);

/** First and last bar whose downbeat lies in [start, end). */
export function barsIn(g: Grid, start: number, end: number): [number, number] | null {
  const d = downbeats(g).filter((b) => b.t >= start - EPS && b.t < end - EPS);
  return d.length ? [d[0].bar, d[d.length - 1].bar] : null;
}

/** Median beat period, 0.5 s without a grid. */
export function beatPeriod(g: Grid): number {
  const n = g.beats.length;
  if (n < 2) return 0.5;
  // a sample is plenty for a median; full sets have thousands of beats
  const step = Math.max(1, Math.floor(n / 512));
  const d: number[] = [];
  for (let i = step; i < n; i += step) d.push((g.beats[i].t - g.beats[i - step].t) / step);
  return median(d);
}

/** The grid beat nearest `t`, or null without beats. */
export function nearestBeat(g: Grid, t: number): GridBeat | null {
  const b = g.beats;
  if (!b.length) return null;
  let lo = 0;
  let hi = b.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (b[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(b[lo - 1].t - t) <= Math.abs(b[lo].t - t) ? b[lo - 1] : b[lo];
}

/** Where `A` starts: 2 bars (8 beats) before `t` on the grid. */
export function preRoll(g: Grid, t: number): number {
  const near = nearestBeat(g, t);
  if (!near) return Math.max(0, t - PREROLL_BARS * BEATS_PER_BAR * 0.5);
  const i = g.beats.indexOf(near);
  return g.beats[Math.max(0, i - PREROLL_BARS * BEATS_PER_BAR)].t;
}

// ---- drops --------------------------------------------------------------------------------------------

const containing = <T extends { start: number; end: number }>(items: T[], t: number): T | undefined =>
  items.find((x) => t >= x.start - EPS && t < x.end - EPS) ?? (items.length && Math.abs(t - items[items.length - 1].end) <= EPS ? items[items.length - 1] : undefined);

export function songAt(a: AnalysisData, t: number): { song: EffectiveSong; index: number } | null {
  const s = containing(a.songs, t);
  return s ? { song: s, index: a.songs.indexOf(s) } : null;
}

/** The part's song: by the engine's song_id, else the song its start lies in. */
export function partSong(a: AnalysisData, p: EffectivePart): { song: EffectiveSong; index: number } | null {
  const i = p.song_id ? a.songs.findIndex((s) => s.id === p.song_id) : -1;
  return i >= 0 ? { song: a.songs[i], index: i } : songAt(a, p.start);
}

const songNameAt = (a: AnalysisData, t: number) => {
  const s = songAt(a, t);
  return s ? songName(s.song, s.index) : "";
};

/** k counts visible drops within the song (the 2c clip name "{Song} · Drop {k}"). */
export function dropNumber(a: AnalysisData, d: EffectiveDrop): number {
  const s = songAt(a, d.t)?.song;
  const same = a.drops.filter((x) => x.visible && (!s || (x.t >= s.start - EPS && x.t < s.end - EPS) || x === d));
  return same.indexOf(d) + 1;
}

/** Side panel title: "Drop {k} · {song}" / "Possible drop · {song}". */
export function dropName(a: AnalysisData, d: EffectiveDrop): string {
  const song = songNameAt(a, d.t);
  const head = d.visible ? `Drop ${dropNumber(a, d)}` : "Possible drop";
  return song ? `${head} · ${song}` : head;
}

export function dropDescription(d: EffectiveDrop): string {
  if (d.kind === "bass_only") return "Only the bass comes back.";
  if (d.kind === "kick_only") return "Only the kick comes back.";
  // added by hand: nothing was heard there, so nothing is claimed
  if (d.source === "user") return "";
  const n = d.absence_bars;
  return n > 0 ? `Kick and bass come back after ${n} ${n === 1 ? "bar" : "bars"}.` : "Kick and bass come back.";
}
/** Lower-case clause for accessible names, with the comma before it; none for a drop added by hand. */
const dropClause = (d: EffectiveDrop) =>
  d.source === "user" ? "" : d.kind === "bass_only" ? ", only the bass comes back" : d.kind === "kick_only" ? ", only the kick comes back" : ", kick and bass come back";

export const confidenceText = (d: EffectiveDrop) => `Confidence: ${d.confidence}.`;

export function provenance(d: EffectiveDrop): string {
  if (d.source === "user") return "Added by you.";
  if (d.promoted) return "Made a drop by you.";
  if (d.moved) return "Moved by you.";
  return "Found by BoothSync.";
}

export interface DropReason {
  level: "warn" | "info";
  /** clause for the To check row and the accessible name ("" for notes) */
  short: string;
  text: string;
}

/** ▲ warnings first, then ⓘ notes. */
export function dropReasons(d: EffectiveDrop): DropReason[] {
  const out: DropReason[] = [];
  if (d.off_downbeat) out.push({ level: "warn", short: "not on beat 1", text: "Not on beat 1 after your bar shift. Move it onto a bar line." });
  // confirmed by ear: the engine keeps its unsure flags (for the auto-cut), the map shows none
  if (d.confirmed) return out;
  if (!d.off_downbeat && !d.timed) out.push({ level: "warn", short: "time not confirmed", text: "Time not confirmed. The auto-cut will hold through it instead of cutting here." });
  if (d.phase_contested) out.push({ level: "warn", short: "bar start unsure", text: "Bar start is unsure here. Check that this is beat 1." });
  if (d.beat_unsure && d.timed) out.push({ level: "info", short: "", text: "Timed from its own kick; the beat around it is unsure." });
  return out;
}

export const needsCheck = (d: EffectiveDrop) => d.off_downbeat || (!d.confirmed && (!d.timed || d.phase_contested));

/** "6:50.0": to the tenth. */
export const fmtTime = formatClock;
/** "6:50", seconds floored: for lists. */
export const fmtShort = (t: number) => formatDuration(Math.floor(t + EPS));
/** A length: "2:31", or "1:15:12" from an hour up. */
export const fmtMinSec = formatDuration;
export const fmtRange = (a: number, b: number) => `${formatClock(a)} – ${formatClock(b)}`;

export function dropAccessibleName(a: AnalysisData, d: EffectiveDrop): string {
  const time = fmtTime(d.t);
  if (!d.visible) return `Possible drop, bar ${d.bar}, ${time}${dropClause(d)}.`;
  const song = songNameAt(a, d.t);
  const warn = dropReasons(d).filter((r) => r.level === "warn");
  const check = warn.length ? ` Needs a check: ${warn.map((r) => r.short).join(", ")}.` : "";
  return `Drop ${dropNumber(a, d)}${song ? `, ${song}` : ""}, bar ${d.bar}, ${time}${dropClause(d)}.${check}`;
}

// ---- hit-testing --------------------------------------------------------------------------------------

export interface Marker {
  kind: "drop" | "possible";
  t: number;
}

/**
 * The marker under `x`: the nearest within 12 px, visible drops before possible ones. DOM boxes are
 * not used: at fit zoom markers sit closer than their hit zones. Exported for the drag (Task 9).
 */
export function hitTest<M extends Marker>(markers: M[], x: number, view: View, widthPx: number): M | null {
  const near = (kind: Marker["kind"]) => {
    let best: M | null = null;
    let bestD = Infinity;
    for (const m of markers) {
      if (m.kind !== kind) continue;
      const d = Math.abs(timeToX(m.t, view, widthPx) - x);
      if (d <= HIT_PX + EPS && d < bestD) {
        best = m;
        bestD = d;
      }
    }
    return best;
  };
  return near("drop") ?? near("possible");
}

/** True when a possible drop sits within 12 px of a visible drop: it gets no head of its own. */
export const hiddenPossible = (d: EffectiveDrop, drops: EffectiveDrop[], view: View, widthPx: number) =>
  !d.visible && drops.some((v) => v.visible && Math.abs(timeToX(v.t, view, widthPx) - timeToX(d.t, view, widthPx)) <= HIT_PX + EPS);

/**
 * True when a possible drop's one-click promote head would crowd another marker: any other drop or
 * possible drop within `--hit-min` px. It then keeps its dashed line, and a press on it selects.
 */
export function possibleHeadHidden(d: EffectiveDrop, drops: EffectiveDrop[], view: View, widthPx: number): boolean {
  if (d.visible) return false;
  const x = timeToX(d.t, view, widthPx);
  return drops.some((o) => o !== d && Math.abs(timeToX(o.t, view, widthPx) - x) < HIT_MIN_PX - EPS);
}

// ---- beat grid ----------------------------------------------------------------------------------------

export function beatsInView(g: Grid, view: View): GridBeat[] {
  const b = g.beats;
  let lo = 0;
  let hi = b.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (b[mid].t < view.start - EPS) lo = mid + 1;
    else hi = mid;
  }
  const out: GridBeat[] = [];
  for (let i = lo; i < b.length && b[i].t < view.end - EPS; i++) out.push(b[i]);
  return out;
}

const pxPerS = (view: View, widthPx: number) => widthPx / Math.max(EPS, view.end - view.start);

/** One 1px line per beat in view once a beat is >= 8 px wide (downbeats marked); else none. */
export function beatLines(g: Grid, view: View, widthPx: number): { x: number; down: boolean }[] {
  if (widthPx <= 0 || !g.beats.length) return [];
  if (beatPeriod(g) * pxPerS(view, widthPx) < BEAT_MIN_PX - EPS) return [];
  return beatsInView(g, view).map((b) => ({ x: timeToX(b.t, view, widthPx), down: b.beat_in_bar === 1 && b.bar >= 1 }));
}

/** Downbeat bar numbers in view once a bar is >= 40 px wide; else none. */
export function barNumbers(g: Grid, view: View, widthPx: number, chips: SpanChip[] = []): { x: number; bar: number }[] {
  if (widthPx <= 0 || !g.beats.length) return [];
  if (beatPeriod(g) * BEATS_PER_BAR * pxPerS(view, widthPx) < BAR_NUM_MIN_PX - EPS) return [];
  const shown = chips.filter((c) => c.fits);
  return beatsInView(g, view)
    .filter((b) => b.beat_in_bar === 1 && b.bar >= 1)
    .map((b) => ({ x: timeToX(b.t, view, widthPx), bar: b.bar }))
    // a chip's words win over a bar number (the number's box: --sp-1 padding plus its digits)
    .filter((b) => {
      const right = b.x + CHIP_INSET_PX + textWidth(String(b.bar), CHIP_FONT_PX);
      return !shown.some((c) => b.x < c.right && right > c.left);
    });
}

/** `--fs-xs`: the span chip's font size, mirrored for the width estimate. */
export const CHIP_FONT_PX = 11;
/** `--sp-1`: the chip's inset from the span start and its own side padding. */
const CHIP_INSET_PX = 4;

export interface SpanChip {
  kind: "unsure" | "contested";
  a: number;
  b: number;
  /** the chip's box on the track, px */
  left: number;
  right: number;
  /** shown with its words; otherwise drawn tight (visually hidden until focused) */
  fits: boolean;
}

/**
 * "Beat unsure" / "Bar start unsure" chips in view, by start time: a chip shows when its span is
 * wide enough for it (the fit rule) and it would not overlap the previous shown chip.
 */
export function chipLayout(g: Grid, view: View, widthPx: number): SpanChip[] {
  const spans = [
    ...g.unsure.map(([a, b]) => ({ kind: "unsure" as const, a, b })),
    ...g.contested.map(([a, b]) => ({ kind: "contested" as const, a, b })),
  ]
    .filter((s) => s.b >= view.start && s.a <= view.end)
    .sort((x, y) => x.a - y.a);
  let lastRight = -Infinity;
  return spans.map((s) => {
    const word = s.kind === "unsure" ? "Beat unsure" : "Bar start unsure";
    const x0 = Math.max(0, timeToX(s.a, view, widthPx));
    const x1 = Math.min(widthPx, timeToX(s.b, view, widthPx));
    const left = x0 + CHIP_INSET_PX;
    const right = left + Math.max(HIT_MIN_PX, textWidth(word, CHIP_FONT_PX) + 2 * CHIP_INSET_PX);
    const fits = fitLabel(x1 - x0, [word], CHIP_FONT_PX) !== "" && left >= lastRight;
    if (fits) lastRight = right;
    return { ...s, left, right, fits };
  });
}

// ---- selection ----------------------------------------------------------------------------------------

export type SelectionKind = "drop" | "possible" | "song" | "boundary" | "part" | "range" | "unsure" | "contested";
/** Kept by kind and time, never by id: ids are renumbered after every edit. */
export interface Selection {
  kind: SelectionKind;
  t: number;
  /** the other end of a ⇧-click range */
  t2?: number;
}

export type Resolved =
  | { kind: "drop" | "possible"; drop: EffectiveDrop }
  | { kind: "song"; song: EffectiveSong; index: number }
  /** index: the song that starts at the boundary */
  | { kind: "boundary"; t: number; index: number }
  | { kind: "part"; part: EffectivePart }
  | { kind: "range"; parts: EffectivePart[]; start: number; end: number }
  | { kind: "unsure" | "contested"; span: Span };

/**
 * Select an item. `seekT` seeks there; null leaves the seek to the track (a pointer click on a part
 * or song lets the track's own scrub seek to the point clicked).
 */
export type SelectFn = (sel: Selection, seekT: number | null) => void;

/** The item a selection names in this analysis, or null (it no longer exists: show the summary). */
export function resolveSelection(a: AnalysisData, sel: Selection | null): Resolved | null {
  if (!sel) return null;
  const tol = MATCH_BEATS * beatPeriod(a.grid);
  switch (sel.kind) {
    case "drop":
    case "possible": {
      const want = sel.kind === "drop";
      let best: EffectiveDrop | null = null;
      for (const d of a.drops)
        if (d.visible === want && Math.abs(d.t - sel.t) <= tol + EPS && (!best || Math.abs(d.t - sel.t) < Math.abs(best.t - sel.t))) best = d;
      return best ? { kind: sel.kind, drop: best } : null;
    }
    case "song": {
      const s = songAt(a, sel.t);
      return s ? { kind: "song", ...s } : null;
    }
    case "boundary": {
      const bar = BEATS_PER_BAR * beatPeriod(a.grid);
      const i = a.songs.findIndex((s, k) => k > 0 && Math.abs(s.start - sel.t) <= bar + EPS);
      return i > 0 ? { kind: "boundary", t: a.songs[i].start, index: i } : null;
    }
    case "part": {
      const p = containing(a.parts, sel.t);
      return p ? { kind: "part", part: p } : null;
    }
    case "range": {
      const lo = Math.min(sel.t, sel.t2 ?? sel.t);
      const hi = Math.max(sel.t, sel.t2 ?? sel.t);
      const first = containing(a.parts, lo);
      const last = containing(a.parts, hi);
      if (!first || !last) return null;
      const parts = a.parts.slice(a.parts.indexOf(first), a.parts.indexOf(last) + 1);
      return { kind: "range", parts, start: first.start, end: last.end };
    }
    case "unsure":
    case "contested": {
      const spans = sel.kind === "unsure" ? a.grid.unsure : a.grid.contested;
      const span = spans.find(([s, e]) => sel.t >= s - EPS && sel.t <= e + EPS);
      return span ? { kind: sel.kind, span } : null;
    }
  }
}

/** Where a selection seeks to, and the time `[`/`]`/`⇧N`/`A` count from. */
export function selectionTime(r: Resolved): number {
  switch (r.kind) {
    case "drop":
    case "possible":
      return r.drop.t;
    case "song":
      return r.song.start;
    case "boundary":
      return r.t;
    case "part":
      return r.part.start;
    case "range":
      return r.start;
    case "unsure":
    case "contested":
      return r.span[0];
  }
}

// ---- To check and navigation --------------------------------------------------------------------------

export interface CheckItem {
  kind: "drop" | "contested";
  t: number;
  t2?: number;
  label: string;
}

/** The review queue: the drops still waiting for a yes or no, and bar start unsure stretches, in time order. */
export function toCheck(a: AnalysisData): CheckItem[] {
  const items: CheckItem[] = [];
  for (const d of a.drops) {
    if (!d.visible || d.confirmed) continue;
    const why = dropReasons(d).find((r) => r.level === "warn")?.short ?? "not checked yet";
    items.push({ kind: "drop", t: d.t, label: `${songNameAt(a, d.t)} · Drop ${dropNumber(a, d)}: ${why}` });
  }
  for (const [s, e] of a.grid.contested) items.push({ kind: "contested", t: s, t2: e, label: `Bar start unsure at ${fmtShort(s)}` });
  return items.sort((x, y) => x.t - y.t);
}

/** ⇧N: the first item after `ref`, wrapping to the first. */
export function nextCheck(items: CheckItem[], ref: number): CheckItem | null {
  return items.find((c) => c.t > ref + 1e-3) ?? items[0] ?? null;
}

/** While it plays, "previous" just after an item means the one before it: pressed twice it goes back two, as on a music player. */
export const BACK_GRACE_S = 1;

/** The item (sorted by time) before or after the playhead: the menu, the keys and the Drops panel all step from there. */
export function stepFrom<T extends { t: number }>(items: readonly T[], playhead: number, dir: 1 | -1, playing = false): T | null {
  if (dir > 0) return items.find((d) => d.t > playhead + 1e-3) ?? null;
  const before = playhead - (playing ? BACK_GRACE_S : 1e-3);
  return items.findLast((d) => d.t < before) ?? null;
}

/** `[` / `]`: the visible drop before / after the playhead; `⌥[` / `⌥]` (`which` "possible"): possible drops. */
export function stepDrop(drops: EffectiveDrop[], playhead: number, dir: 1 | -1, which: "drop" | "possible" = "drop", playing = false): EffectiveDrop | null {
  return stepFrom(drops.filter((d) => d.visible === (which === "drop")).sort((x, y) => x.t - y.t), playhead, dir, playing);
}

/** Said when there is no drop that way. */
export const noDropThatWay = (dir: 1 | -1, what = "drop") => `No ${what} ${dir > 0 ? "after" : "before"} the playhead.`;

// ---- summary ------------------------------------------------------------------------------------------

export function unsureSummary(g: Grid): string | null {
  if (!g.unsure.length) return null;
  const total = g.unsure.reduce((s, [a, b]) => s + (b - a), 0);
  const n = g.unsure.length;
  return `Beat unsure: ${fmtMinSec(total)} in ${n} ${n === 1 ? "stretch" : "stretches"}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Analyzed Nov 17, 21:14 · took 2:31" */
export function analysedFooter(createdAt: string, timings: Record<string, number>): string {
  const d = new Date(createdAt);
  const took = Object.values(timings).reduce((s, x) => s + (Number.isFinite(x) ? x : 0), 0);
  const when = Number.isNaN(d.getTime())
    ? ""
    : `${MONTHS[d.getMonth()]} ${d.getDate()}, ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return when ? `Analyzed ${when} · took ${fmtMinSec(took)}` : `Took ${fmtMinSec(took)}`;
}

const num = (e: OverrideEntry, k: string) => (typeof e[k] === "number" ? (e[k] as number) : 0);

const ORPHAN_TEXT: [OverrideKey, (e: OverrideEntry) => string][] = [
  ["drops_moved", (e) => `Drop moved from ${fmtShort(num(e, "from_t"))}: no drop found there now`],
  ["drops_added", (e) => `Drop added at ${fmtShort(num(e, "t"))}: no bar line there now`],
  ["drops_removed", (e) => `Drop removed at ${fmtShort(num(e, "t"))}: no drop found there now`],
  ["drops_promoted", (e) => `Drop made at ${fmtShort(num(e, "t"))}: no possible drop there now`],
  ["song_splits", (e) => `Song split at ${fmtShort(num(e, "t"))}: no bar line there now`],
  ["song_merges", (e) => `Songs merged at ${fmtShort(num(e, "t"))}: no song boundary there now`],
  ["names", (e) => `Name “${String(e.name ?? "")}” at ${fmtShort(num(e, "t"))}: nothing there now`],
  ["bar_shifts", (e) => `Beat 1 moved in ${fmtShort(num(e, "start"))} – ${fmtShort(num(e, "end"))}: no beats there now`],
  ["bars_confirmed", (e) => `Bar lines confirmed in ${fmtShort(num(e, "start"))} – ${fmtShort(num(e, "end"))}: no bar start unsure stretch there now`],
  ["drops_confirmed", (e) => `Drop time confirmed at ${fmtShort(num(e, "t"))}: no drop found there now`],
  ["drops_dismissed", () => "A \u201cnot a drop\u201d you marked no longer matches a possible drop."],
  ["missed_dismissed", () => "A \u201cnot a drop\u201d you marked on a bass jump no longer matches one."],
  ["part_edits", (e) => `Section edit at ${fmtShort(num(e, "t"))}: no section there now`],
];

/** One plain sentence per orphaned edit (its target is gone after a re-run; it has no effect). */
export function orphanLines(ov: AnalysisData["overrides"]): string[] {
  const out: string[] = [];
  for (const [k, text] of ORPHAN_TEXT) for (const e of ov[k] ?? []) if (e.orphaned) out.push(text(e));
  return out;
}

export const editCount = (ov: AnalysisData["overrides"]) => Object.values(ov).reduce((s, list) => s + (list?.length ?? 0), 0);

// ---- analysis state -----------------------------------------------------------------------------------

export const COPY = {
  queued: "Music analysis is queued.",
  running: "Analyzing the music…",
  newMaster: "Analyzing the new music.",
  failed: "Music analysis failed.",
  stale: "The music changed. Showing the last song map until the new one is ready.",
  staleIdle: "The music changed.",
  noMaster: "No music yet.",
  offline: "Connect the music's drive to analyze it.",
  noBeats: "No steady beat found in this music.",
  modelUnavailable: "BoothSync needs one download to find your drops. Connect to the internet, then try again.",
  modelDownload: "Couldn't download what BoothSync needs to find drops (84 MB, once). Connect to the internet, then try again.",
  unreadable: "The saved analysis couldn't be read. Re-run it to rebuild the map.",
  staleNotice: "The music changed: this is the old map, read-only. Your edits come back after the new analysis.",
  staleUpgrade: "BoothSync got better at finding drops: re-analyzing. Showing the previous map until then.",
  staleUpgradeIdle: "BoothSync got better at finding drops.",
  staleUpgradeNotice: "BoothSync got better at finding drops. Your drops and edits stay.",
  /** the progress line under the stale notice, per reason */
  staleProgress: "Analyzing the new music…",
  staleUpgradeProgress: "Re-analyzing…",
  rerunOffline: "Connect the drive to re-run.",
  cancelled: "Music analysis was canceled.",
  engineLost: "BoothSync isn't responding. Quit and reopen it, then try again.",
  loadFailed: "Couldn't load the song map.",
  rerunRunning: "Music analysis is already running.",
  beatUnsure: "Beat lost here: the cut holds through it.",
  beatUnsureLong: "The beat couldn't be tracked here. The auto-cut holds the cut through this stretch instead of cutting.",
  barStartUnsure: "Is beat 1 right? Listen from 2 bars before (A).",
  barStartUnsureLong: "BoothSync isn't sure which beat is beat 1 here. Listen from 2 bars before (A) and check the lines.",
  possibleConsequence: "Not used for cuts yet.",
  possibleConsequenceLong: "Not used for cuts until you make it a drop.",
  noDrops: "No drops yet. Press D on one.",
  noDropsLong: "No drops found. Put the playhead on one and press D, or make a possible drop a drop.",
  oneSong: "One song. Press S at a track change.",
  oneSongLong: "One song so far. Press S at a track change to split it.",
} as const;

/** idle: the last job was cancelled and nothing runs; error: GET /analysis failed with nothing to show */
export type MapPhase = "loading" | "unset" | "offline" | "queued" | "running" | "idle" | "ready" | "stale" | "failed" | "error";

export interface MapNote {
  text: string;
  /** an inline button after the text */
  action?: "retry" | "rerun" | "reload";
}

export interface MapState {
  phase: MapPhase;
  /** the effective analysis to draw, if any */
  data: AnalysisData | null;
  /** head line 2 */
  head: string;
  /** `.badge.review` before the head text */
  badge?: "Out of date";
  /** the strip's lane-note */
  note: MapNote | null;
  /** drawn at 45%: an out-of-date map must never read as the answer */
  dim: boolean;
  /** no edits (stale, failed with a previous map, engine lost) */
  readOnly: boolean;
  /** a job is queued or running (progress is known) */
  live: boolean;
  pct: number | null;
  /** flagged drops + bar start unsure stretches */
  toCheck: number;
  /** what the to-check count is made of, in words ("1 drop off the beat and 6 stretches where the bar start is unsure") */
  /** the stale notice: the master changed, or BoothSync's analysis improved */
  staleNotice?: string;
  /** the progress line while the stale map's re-run runs ("Re-analyzing…" or "Analyzing the new master…") */
  staleProgress?: string;
  toCheckWhat: string;
  noBeats: boolean;
  failure?: { text: string; detail: string; action: "retry" | "rerun" };
  /** why Re-run is disabled (plain text), or null */
  rerunBlocked: string | null;
  /** the last GET /analysis failed (offer Retry) */
  loadFailed: boolean;
}

export interface MapContext {
  masterSet: boolean;
  masterOffline: boolean;
  engineLost: boolean;
  /** the last GET /analysis failed */
  fetchError?: boolean;
}

const cancelled = (s: MapState): MapState => ({ ...s, phase: "idle", head: "Canceled", note: { text: COPY.cancelled, action: "rerun" } });

export const hasData = (v: AnalysisView | null): v is AnalysisView & AnalysisData => !!v && !!v.grid && Array.isArray(v.drops);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every analysis state of the Copy table and the States checklist, from the GET response. */
export function mapState(v: AnalysisView | null, ctx: MapContext): MapState {
  const base: MapState = {
    phase: "loading", data: null, head: "", note: null, dim: false, readOnly: ctx.engineLost, live: false, pct: null, toCheck: 0, toCheckWhat: "", noBeats: false,
    rerunBlocked: ctx.engineLost ? COPY.engineLost : null, loadFailed: false,
  };
  if (!ctx.masterSet || v?.detail === "no_master") return { ...base, phase: "unset", note: { text: COPY.noMaster }, rerunBlocked: COPY.noMaster };
  const failedLoad = ctx.fetchError && !ctx.engineLost; // engine lost: the shell's notice says why
  if (!v) return failedLoad ? { ...base, phase: "error", loadFailed: true, note: { text: COPY.loadFailed, action: "reload" } } : base;
  const s0 = mapView(v, ctx, base);
  // a failed refetch: keep the last map, but never let it read as current
  if (failedLoad)
    return {
      ...s0, loadFailed: true, note: { text: COPY.loadFailed, action: "reload" },
      ...(s0.data ? { dim: true, readOnly: true, badge: "Out of date" as const } : {}),
    };
  return s0;
}

function mapView(v: AnalysisView, ctx: MapContext, base: MapState): MapState {
  const live = typeof v.progress === "number";
  const pct = live ? runningPct(v.progress ?? 0) : null;
  const rerunBlocked = ctx.engineLost ? COPY.engineLost : ctx.masterOffline ? COPY.rerunOffline : live ? COPY.rerunRunning : null;
  const data = hasData(v) ? (v as AnalysisData) : null;
  const s: MapState = { ...base, data, live, pct, rerunBlocked };
  if (data) {
    const items = toCheck(data);
    // the same count as the Drops tab and strip: the drops waiting for a yes or no
    const drops = items.filter((c) => c.kind === "drop").length;
    s.toCheck = drops;
    s.toCheckWhat = drops ? `${plural(drops, "drop")} waiting for a yes or no` : "";
    s.noBeats = data.grid.beats.length === 0;
  }

  if (v.status === "failed") {
    const failure =
      v.code === "model_unavailable"
        ? { text: COPY.modelUnavailable, detail: v.detail ?? "", action: "retry" as const }
        : v.code === "model_download_failed"
          ? { text: COPY.modelDownload, detail: v.detail ?? "", action: "retry" as const }
        : v.code === "unreadable_analysis"
          ? { text: COPY.unreadable, detail: v.detail ?? "", action: "rerun" as const }
          : { text: COPY.failed, detail: v.detail ?? "", action: "retry" as const };
    // a re-run of the current master failed: that map is still the answer (full strength, editable);
    // the failure notice sits above it in the panel, and no lane-note covers the strip
    if (data && v.current) return { ...s, phase: "failed", head: "Analysis failed", failure, note: s.noBeats ? { text: COPY.noBeats } : null };
    return {
      ...s, phase: "failed", head: "Analysis failed", failure, note: { text: COPY.failed, action: failure.action },
      ...(data ? { dim: true, readOnly: true, badge: "Out of date" as const } : {}),
    };
  }
  if (v.status === "stale") {
    if (data)
      return {
        ...s, phase: "stale", dim: true, readOnly: true, badge: "Out of date", head: pct !== null ? `Re-analyzing… ${pct}%` : "",
        note: v.stale_reason === "version"
          ? live ? { text: COPY.staleUpgrade } : { text: COPY.staleUpgradeIdle, action: "rerun" }
          : live ? { text: COPY.stale } : { text: COPY.staleIdle, action: "rerun" },
        staleNotice: v.stale_reason === "version" ? COPY.staleUpgradeNotice : COPY.staleNotice,
        staleProgress: v.stale_reason === "version" ? COPY.staleUpgradeProgress : COPY.staleProgress,
      };
    // another master path: the engine queues the new analysis
    if (ctx.masterOffline && !live) return { ...s, phase: "offline", head: "Music offline", note: { text: COPY.offline } };
    if (v.job_id && !live) return cancelled(s);
    return live && (v.progress ?? 0) > 0
      ? { ...s, phase: "running", head: `Analyzing… ${pct}%`, note: { text: COPY.newMaster } }
      : { ...s, phase: "queued", head: "Queued", note: { text: COPY.newMaster } };
  }
  if (v.status === "pending") {
    if (v.detail === "master_offline" || (ctx.masterOffline && !live)) return { ...s, phase: "offline", head: "Music offline", note: { text: COPY.offline } };
    // the job is gone without a result (cancelled): the engine won't queue it again by itself
    if (v.job_id && !live) return cancelled(s);
    return { ...s, phase: "queued", head: "Queued", note: { text: COPY.queued } };
  }
  if (v.status === "running" && !data) return { ...s, phase: "running", head: `Analyzing… ${pct ?? 0}%`, note: { text: COPY.running } };
  if (!data) return s;
  const visible = data.drops.filter((d) => d.visible).length;
  return {
    ...s,
    phase: "ready",
    head: v.status === "running" ? `Re-analyzing… ${pct ?? 0}%` : plural(visible, "drop"),
    note: s.noBeats ? { text: COPY.noBeats } : null,
  };
}

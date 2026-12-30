/**
 * Song map edits: pure helpers for snapping, the drag, the PATCH ops of each gesture (one gesture =
 * one PATCH = one undo step), optimistic drawing, rejection copy and the undo stack (spec:
 * docs/superpowers/specs/2026-11-16-boothsync-ui-phase2a-ux.md, "useAnalysis" and Copy). Display and
 * state helpers stay in ./songMap.
 */
import type { AnalysisData, EffectiveDrop, EffectivePart, Grid, GridBeat, OverrideOp, OverridesSnapshot, PartKind } from "../api/types";
import { beatPeriod, downbeats, dropNumber, fmtShort, fmtTime, kindWord, MATCH_BEATS, songName, type Selection } from "./songMap";
import type { View } from "./timeline";
import { timeToX } from "./timeline";

const EPS = 1e-6;
/** Undo keeps this many steps (a session stack). */
export const UNDO_MAX = 50;
/** Downbeat ticks are drawn during a drag when they are at least this far apart. */
export const TICK_MIN_PX = 3;
/** A pointer must move this far before a press becomes a drag. */
export const DRAG_THRESHOLD_PX = 4;
/** `--sp-5`: the view pans while the pointer is this close to the track's edge during a drag. */
export const EDGE_PAN_PX = 24;
/** ⌥⇧ arrows move by a phrase. */
export const PHRASE_BARS = 8;

/** True of every way a map can be read-only: a new analysis on its way or failed, or a map that couldn't be read. */
export const PAUSED = "Edits are paused until the song map is up to date.";

// ---- snapping ---------------------------------------------------------------------------------------

/** The engine's shortest music (MIN_MUSIC_S): the start and end stay at least this far apart. */
export const MIN_MUSIC_S = 10;

/** First index in sorted downbeats with t >= x. */
function lowerBound(downs: GridBeat[], x: number): number {
  let lo = 0;
  let hi = downs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (downs[mid].t < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The nearest downbeat to `t` that passes `ok`, searching outward; null if none. */
function nearestDownbeat(g: Grid, t: number, ok: (b: GridBeat) => boolean = () => true): GridBeat | null {
  return nearestIn(downbeats(g), t, ok);
}

/** The nearest grid line to `t` that passes `ok`: a downbeat, or any beat with `anyBeat` (⌥ held while dragging). */
export function nearestLine(g: Grid, t: number, anyBeat: boolean, ok: (b: GridBeat) => boolean = () => true): GridBeat | null {
  return anyBeat ? nearestIn(g.beats, t, ok) : nearestDownbeat(g, t, ok);
}

/** The nearest of the sorted `downs` to `t` that passes `ok`, searching outward; null if none. */
function nearestIn(downs: GridBeat[], t: number, ok: (b: GridBeat) => boolean): GridBeat | null {
  if (!downs.length) return null;
  const i = lowerBound(downs, t);
  let l = i - 1;
  let r = i;
  while (l >= 0 || r < downs.length) {
    const left = l >= 0 ? downs[l] : null;
    const right = r < downs.length ? downs[r] : null;
    const pickLeft = left && (!right || Math.abs(left.t - t) <= Math.abs(right.t - t));
    const b = pickLeft ? left : right;
    if (pickLeft) l--;
    else r++;
    if (b && ok(b)) return b;
  }
  return null;
}

/** The effective downbeat (beat 1, bar >= 1) nearest `t`. */
export const snapDownbeat = (g: Grid, t: number) => nearestDownbeat(g, t);

/** Where a dragged drop lands: the nearest downbeat not within 2 beats of another drop (engine MATCH_BEATS). */
export function dropDragTarget(a: AnalysisData, d: EffectiveDrop, t: number): GridBeat | null {
  const tol = MATCH_BEATS * beatPeriod(a.grid);
  const others = a.drops.filter((x) => x !== d);
  return nearestDownbeat(a.grid, t, (b) => !others.some((x) => Math.abs(x.t - b.t) <= tol + EPS));
}

/** Where a dragged song start lands: a downbeat strictly inside the two songs it divides. */
export function boundaryDragTarget(a: AnalysisData, index: number, t: number): GridBeat | null {
  const lo = a.songs[index - 1]?.start ?? -Infinity;
  const hi = a.songs[index + 1]?.start ?? a.songs[index]?.end ?? Infinity;
  return nearestDownbeat(a.grid, t, (b) => b.t > lo + EPS && b.t < hi - EPS);
}

/** The engine keeps every section at least a bar long (a move is clamped, a split refused). */
const barS = (g: Grid) => 4 * beatPeriod(g);

/**
 * Where a dragged section edge lands: a bar line (any beat with `anyBeat`) inside the two sections
 * it divides, each keeping at least a bar. `index`: the section that starts at the edge.
 */
export function partEdgeTarget(a: AnalysisData, index: number, t: number, anyBeat = false): GridBeat | null {
  const lo = (a.parts[index - 1]?.start ?? -Infinity) + barS(a.grid);
  const hi = (a.parts[index]?.end ?? Infinity) - barS(a.grid);
  return nearestLine(a.grid, t, anyBeat, (b) => b.t >= lo - EPS && b.t <= hi + EPS);
}

/** A time off the beat grid (before the first beat or after the last): `bar` 0. */
const freeTime = (t: number): GridBeat => ({ t: Math.round(t * 10) / 10, bar: 0, beat_in_bar: 0, confidence: 0 });

/**
 * Where a dragged music start or end lands: on a bar line (any beat with `anyBeat`) inside the beat
 * grid; outside it (a quiet intro or outro has no beats) at the tenth of a second. Kept on the
 * master and at least MIN_MUSIC_S from the other edge.
 */
export function musicEdgeTarget(a: AnalysisData, edge: "start" | "end", t: number, anyBeat = false): GridBeat | null {
  const [m0, m1] = a.music_span;
  const lo = edge === "start" ? 0 : m0 + MIN_MUSIC_S;
  const hi = edge === "start" ? m1 - MIN_MUSIC_S : a.duration_s;
  if (hi < lo) return null;
  const x = Math.min(hi, Math.max(lo, t));
  const beats = a.grid.beats;
  const half = beatPeriod(a.grid) / 2;
  if (!beats.length || x < beats[0].t - half || x > beats[beats.length - 1].t + half) return freeTime(x);
  return nearestLine(a.grid, x, anyBeat, (b) => b.t >= lo - EPS && b.t <= hi + EPS) ?? freeTime(x);
}

/** The beat `n` beats from the one nearest `t` (negative: earlier), or null past the grid. */
export function stepBeat(g: Grid, t: number, n: number): GridBeat | null {
  const i = lowerBound(g.beats, t - EPS);
  const near = [g.beats[i - 1], g.beats[i]].filter(Boolean).sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
  if (!near) return null;
  return g.beats[g.beats.indexOf(near) + n] ?? null;
}

/** The downbeat `bars` bars from the one nearest `t` (negative: earlier), or null past the grid. */
export function stepDownbeat(g: Grid, t: number, bars: number): GridBeat | null {
  const downs = downbeats(g);
  const near = nearestDownbeat(g, t);
  if (!near) return null;
  return downs[downs.indexOf(near) + bars] ?? null;
}

/** x of each downbeat in view while dragging, when they are at least 3 px apart; else none. */
export function downbeatTicks(g: Grid, view: View, widthPx: number): number[] {
  if (widthPx <= 0) return [];
  const barPx = 4 * beatPeriod(g) * (widthPx / Math.max(EPS, view.end - view.start));
  if (barPx < TICK_MIN_PX - EPS) return [];
  const downs = downbeats(g);
  const out: number[] = [];
  for (let i = lowerBound(downs, view.start - EPS); i < downs.length && downs[i].t < view.end - EPS; i++) out.push(timeToX(downs[i].t, view, widthPx));
  return out;
}

const bars = (n: number) => `${n} ${n === 1 ? "bar" : "bars"}`;

/**
 * `<DragReadout>`: "Bar {n} · {H:MM:SS.mmm}" ("Bar {n}, beat {b}" off the bar line; the time alone off
 * the grid) / "{k} bar(s) earlier|later" ("" when it has not moved).
 */
export function dragReadout(g: Grid, fromT: number, to: GridBeat): { line1: string; line2: string } {
  if (to.bar < 1) return { line1: fmtTime(to.t), line2: "" };
  const from = nearestDownbeat(g, fromT);
  const k = from ? to.bar - from.bar : 0;
  const at = to.beat_in_bar === 1 ? `Bar ${to.bar}` : `Bar ${to.bar}, beat ${to.beat_in_bar}`;
  return { line1: `${at} · ${fmtTime(to.t)}`, line2: k === 0 ? "" : `${bars(Math.abs(k))} ${k < 0 ? "earlier" : "later"}` };
}

/** "bar 211" / "bar 211, beat 3" / "" (off the grid): where a grip landed, for the done line. */
const lineWords = (to: GridBeat) => (to.bar < 1 ? "" : to.beat_in_bar === 1 ? `bar ${to.bar}, ` : `bar ${to.bar} beat ${to.beat_in_bar}, `);

// ---- edits --------------------------------------------------------------------------------------------

/** A positional change drawn before the engine answers (parts and ids wait for the response). */
export type Optimistic =
  /** `confirmed`: the same change also says yes to it, so it never shows as "not checked" while it saves */
  | { kind: "move"; from: number; to: number; confirmed?: boolean }
  | { kind: "promote"; t: number; confirmed?: boolean }
  | { kind: "dismiss"; t: number }
  | { kind: "boundary"; from: number; to: number }
  /** a section edge: the section ending at `from` and the one starting there */
  | { kind: "edge"; from: number; to: number }
  | { kind: "music"; edge: "start" | "end"; to: number };

export interface Edit {
  ops: OverrideOp[];
  /** the undo label ("Move Drop 2") */
  label: string;
  /** announced when saved */
  done: string;
  /** the selection afterwards (re-resolved by kind and time) */
  select?: Selection;
  optimistic?: Optimistic;
  /** the time the edit aims at (for rejection copy) */
  target?: number;
  /** what a refusal names it by ("Drop at 6:50"), when the screen has moved on since */
  about?: string;
  /** selected again when it isn't saved (else the selection from before, when `select` changed it) */
  back?: Selection;
}

const dropLabel = (a: AnalysisData, d: EffectiveDrop) => `Drop ${dropNumber(a, d)}`;
const mid = (x: { start: number; end: number }) => Math.round(((x.start + x.end) / 2) * 1e4) / 1e4;
const cleanName = (name: string) => name.trim() || null;
/** A section's word: its name, else its kind ("Groove"). */
export const partWord = (p: EffectivePart) => p.name || kindWord(p.kind);

/** "a Drop", "an Outro" */
const aKind = (k: PartKind) => `${/^[aeiou]/i.test(kindWord(k)) ? "an" : "a"} ${kindWord(k)}`;

export const edits = {
  moveDrop: (a: AnalysisData, d: EffectiveDrop, to: GridBeat): Edit => ({
    ops: [{ op: "move_drop", t: d.t, to: to.t }],
    label: `Move ${dropLabel(a, d)}`,
    done: `${dropLabel(a, d)} moved to bar ${to.bar}, ${fmtTime(to.t)}.`,
    select: { kind: "drop", t: to.t },
    optimistic: { kind: "move", from: d.t, to: to.t },
    target: to.t,
  }),
  addDrop: (a: AnalysisData, t: number): Edit | null => {
    const b = snapDownbeat(a.grid, t);
    if (!b) return null;
    return { ops: [{ op: "add_drop", t: b.t }], label: "Add drop", done: `Drop added at bar ${b.bar}.`, select: { kind: "drop", t: b.t }, target: b.t };
  },
  /**
   * Drops step: a drop added with its time confirmed, one PATCH and one undo step. Where the engine
   * would bring back a removed drop or make a possible drop off the bar line a drop instead, the
   * confirm is left out (the engine refuses it off the bar line).
   */
  addConfirmed: (a: AnalysisData, t: number): Edit | null => {
    const e = edits.addDrop(a, t);
    if (!e || e.target === undefined) return e;
    const at = e.target;
    const tol = MATCH_BEATS * beatPeriod(a.grid) + EPS;
    const possible = a.drops.find((d) => !d.visible && Math.abs(d.t - at) <= tol);
    const removed = (a.overrides?.drops_removed ?? []).some((r) => typeof r.t === "number" && Math.abs(r.t - at) <= tol);
    if (possible?.off_downbeat || removed) return e;
    return { ...e, ops: [...e.ops, { op: "confirm_drop", t: at }], done: `${e.done.slice(0, -1)}, confirmed.` };
  },
  removeDrop: (a: AnalysisData, d: EffectiveDrop): Edit => ({
    ops: [{ op: "remove_drop", t: d.t }],
    label: `Remove ${dropLabel(a, d)}`,
    done: `${dropLabel(a, d)} removed.`,
    target: d.t,
  }),
  promote: (_a: AnalysisData, d: EffectiveDrop): Edit => ({
    ops: [{ op: "promote_drop", t: d.t }],
    label: "Make it a drop",
    done: `Made a drop at bar ${d.bar}.`,
    select: { kind: "drop", t: d.t },
    optimistic: { kind: "promote", t: d.t },
    target: d.t,
  }),
  /** Drops › Maybe "Yes, make it a drop": made a drop with its time confirmed, one undo step (no confirm off the bar line: the engine refuses it there) */
  promoteConfirmed: (a: AnalysisData, d: EffectiveDrop): Edit => {
    const e = edits.promote(a, d);
    return d.off_downbeat ? e : { ...e, ops: [...e.ops, { op: "confirm_drop", t: d.t }], optimistic: { kind: "promote", t: d.t, confirmed: true } };
  },
  /** Drops › Maybe "Make the likely ones drops": every one made a drop with its time confirmed, one undo step */
  promoteMany: (_a: AnalysisData, ds: EffectiveDrop[]): Edit => ({
    ops: ds.flatMap((d) => [{ op: "promote_drop" as const, t: d.t }, ...(d.off_downbeat ? [] : [{ op: "confirm_drop" as const, t: d.t }])]),
    label: `Add ${ds.length} drops`,
    done: `Added ${ds.length} likely ${ds.length === 1 ? "drop" : "drops"}.`,
  }),
  /** Drops › Maybe "Mark the unlikely ones not drops": one undo step */
  dismissMany: (_a: AnalysisData, ds: EffectiveDrop[]): Edit => ({
    ops: ds.map((d) => ({ op: "dismiss_possible" as const, t: d.t })),
    label: `Not drops (${ds.length})`,
    done: `Marked ${ds.length} unlikely ${ds.length === 1 ? "drop" : "drops"} as not a drop.`,
  }),
  /** A possible song change: start a new song there (a split), or say it isn't one */
  acceptSongMaybe: (_a: AnalysisData, t: number): Edit => ({
    ops: [{ op: "split_song", t }],
    label: "New song",
    done: `New song from ${fmtShort(t)}.`,
    target: t,
  }),
  dismissSongMaybe: (_a: AnalysisData, t: number): Edit => ({
    ops: [{ op: "dismiss_song_maybe", t }],
    label: "Not a new song",
    done: `Not a new song at ${fmtShort(t)}.`,
    target: t,
  }),
  /** Drops › Maybe "No, not a drop": it stays a possible drop, marked (and off the Maybe list) */
  /** Drops › Suggestions "No" on a "bass jumps here" moment: it isn't offered again (one undo step) */
  dismissMissed: (_a: AnalysisData, t: number): Edit => ({
    ops: [{ op: "dismiss_missed", t }],
    label: "Not a drop",
    done: "Marked not a drop.",
    target: t,
  }),
  dismiss: (_a: AnalysisData, d: EffectiveDrop): Edit => ({
    ops: [{ op: "dismiss_possible", t: d.t }],
    label: "Not a drop",
    done: `Marked not a drop at bar ${d.bar}.`,
    optimistic: { kind: "dismiss", t: d.t },
    target: d.t,
  }),
  /** Drops › Found "Yes" on a drop off the bar line: onto the nearest bar line and confirmed there, one undo step; null when that bar is taken */
  snapConfirm: (a: AnalysisData, d: EffectiveDrop): Edit | null => {
    const to = snapDownbeat(a.grid, d.t);
    if (!to || dropDragTarget(a, d, d.t)?.t !== to.t) return null;
    return {
      ops: [{ op: "move_drop", t: d.t, to: to.t }, { op: "confirm_drop", t: to.t }],
      label: `Confirm ${dropLabel(a, d)}`,
      done: `${dropLabel(a, d)} moved to bar ${to.bar} and confirmed.`,
      optimistic: { kind: "move", from: d.t, to: to.t, confirmed: true },
      target: to.t,
    };
  },
  confirmDrop: (a: AnalysisData, d: EffectiveDrop): Edit => ({
    ops: [{ op: "confirm_drop", t: d.t }],
    label: `Confirm ${dropLabel(a, d)}`,
    done: `${dropLabel(a, d)}: time confirmed.`,
    select: { kind: "drop", t: d.t },
    target: d.t,
  }),
  /** To check › "Put it back": a drop's yes is taken back, and it waits for one again. */
  unconfirmDrop: (a: AnalysisData, d: EffectiveDrop): Edit => {
    const tol = MATCH_BEATS * beatPeriod(a.grid) + EPS;
    const all = snapshot(a.overrides);
    const yes = (all.drops_confirmed ?? []) as { t: number }[];
    return {
      ops: [{ op: "restore", overrides: { ...all, drops_confirmed: yes.filter((x) => Math.abs(x.t - d.t) > tol && (d.anchor_t === null || Math.abs(x.t - d.anchor_t) > tol)) } as OverridesSnapshot }],
      label: `Put ${dropLabel(a, d)} back to check`,
      done: `${dropLabel(a, d)} is back to check.`,
      target: d.t,
    };
  },
  splitSong: (a: AnalysisData, t: number): Edit | null => {
    const b = snapDownbeat(a.grid, t);
    if (!b) return null;
    return { ops: [{ op: "split_song", t: b.t }], label: "Split song", done: `Song split at bar ${b.bar}.`, select: { kind: "boundary", t: b.t }, target: b.t };
  },
  merge: (boundaryT: number): Edit => ({ ops: [{ op: "merge_songs", t: boundaryT }], label: "Merge songs", done: "Songs merged.", target: boundaryT }),
  moveBoundary: (a: AnalysisData, index: number, to: GridBeat): Edit => {
    const from = a.songs[index].start;
    return {
      ops: [{ op: "merge_songs", t: from }, { op: "split_song", t: to.t }],
      label: "Move song start",
      done: `Song start moved to bar ${to.bar}, ${fmtTime(to.t)}.`,
      select: { kind: "boundary", t: to.t },
      optimistic: { kind: "boundary", from, to: to.t },
      target: to.t,
    };
  },
  /** Where the music starts or ends (null: back to what the analysis found). The export, fades and chapters follow. */
  setMusicEdge: (edge: "start" | "end", t: number | null): Edit => ({
    ops: [{ op: edge === "start" ? "set_music_start" : "set_music_end", t }],
    label: edge === "start" ? "Set where the music starts" : "Set where the music ends",
    done: t === null ? `Music ${edge === "start" ? "start" : "end"} back to what BoothSync found.` : `The music now ${edge === "start" ? "starts" : "ends"} at ${fmtTime(t)}.`,
  }),
  /** Drag a music edge: on the grid line it landed on. */
  moveMusicEdge: (edge: "start" | "end", to: GridBeat): Edit => ({
    ...edits.setMusicEdge(edge, to.t),
    done: `The music now ${edge === "start" ? "starts" : "ends"} at ${lineWords(to)}${fmtTime(to.t)}.`,
    optimistic: { kind: "music", edge, to: to.t },
    target: to.t,
  }),
  /** Delete a song: it joins the song before (the first song joins the next); null with one song. */
  deleteSong: (a: AnalysisData, index: number): Edit | null => {
    if (a.songs.length < 2 || !a.songs[index]) return null;
    const s = a.songs[index];
    const into = index > 0 ? index - 1 : 1;
    const kept = a.songs[into];
    return {
      // the engine names a merged song after the track that covers most of it, which can be the deleted one's
      ops: [
        { op: "merge_songs", t: index > 0 ? s.start : a.songs[1].start },
        ...(kept.name || s.name ? [{ op: "rename_song" as const, t: (kept.start + kept.end) / 2, name: kept.name }] : []),
      ],
      label: `Delete ${songName(s, index)}`,
      done: `${songName(s, index)} deleted. It joins ${songName(kept, into)}.`,
      select: { kind: "song", t: a.songs[Math.min(into, index)].start },
      target: s.start,
    };
  },
  /** Drag the edge between two sections: `index` is the section that starts at it. */
  movePartEdge: (a: AnalysisData, index: number, to: GridBeat): Edit => {
    const left = a.parts[index - 1];
    const right = a.parts[index];
    return {
      ops: [{ op: "move_part_edge", t: right.start, to: to.t }],
      label: "Move section edge",
      done: `Edge between ${partWord(left)} and ${partWord(right)} moved to ${lineWords(to)}${fmtTime(to.t)}.`,
      select: { kind: "part", t: to.t },
      optimistic: { kind: "edge", from: right.start, to: to.t },
      target: to.t,
    };
  },
  /** Split a section at the bar line nearest `t` inside it; null when there is none. */
  splitPart: (a: AnalysisData, p: EffectivePart, t: number): Edit | null => {
    const bar = barS(a.grid);
    const b = nearestDownbeat(a.grid, t, (x) => x.t >= p.start + bar - EPS && x.t <= p.end - bar + EPS);
    if (!b) return null;
    return {
      ops: [{ op: "split_part", t: b.t }],
      label: `Split ${partWord(p)}`,
      done: `${partWord(p)} split at bar ${b.bar}.`,
      select: { kind: "part", t: b.t },
      target: b.t,
    };
  },
  /** Delete a section: it joins the one before (the first joins the next); null when it is the only one. */
  deletePart: (a: AnalysisData, p: EffectivePart): Edit | null => {
    const i = a.parts.indexOf(p);
    if (a.parts.length < 2 || i < 0) return null;
    const into = i > 0 ? a.parts[i - 1] : a.parts[1];
    return {
      ops: [{ op: "delete_part", t: mid(p) }],
      label: `Delete ${partWord(p)}`,
      done: `${partWord(p)} deleted. It joins ${partWord(into)}.`,
      select: { kind: "part", t: into.start },
      target: p.start,
    };
  },
  setPartKind: (p: EffectivePart, kind: PartKind): Edit => ({
    ops: [{ op: "set_part_kind", t: mid(p), kind }],
    label: `Make ${partWord(p)} ${aKind(kind)}`,
    done: `${partWord(p)} is now ${aKind(kind)}.`,
    select: { kind: "part", t: p.start },
    target: p.start,
  }),
  renameSong: (a: AnalysisData, index: number, name: string): Edit => {
    const s = a.songs[index];
    const n = cleanName(name);
    return {
      ops: [{ op: "rename_song", t: mid(s), name: n }],
      label: `Rename ${songName(s, index)}`,
      done: n ? `Song renamed to ${n}.` : "Song name cleared.",
    };
  },
  renamePart: (p: EffectivePart, name: string): Edit => {
    const n = cleanName(name);
    return {
      ops: [{ op: "rename_part", t: mid(p), name: n }],
      label: `Rename ${p.name || p.kind.charAt(0).toUpperCase() + p.kind.slice(1)}`,
      done: n ? `Section renamed to ${n}.` : "Section name cleared.",
    };
  },
  shiftBars: (start: number, end: number, shift: -1 | 1): Edit => ({
    ops: [{ op: "shift_bars", start, end, shift }],
    label: "Move beat 1",
    done: `Beat 1 moved one beat ${shift > 0 ? "later" : "earlier"}.`,
  }),
  confirmBars: (start: number, end: number): Edit => ({
    ops: [{ op: "confirm_bars", start, end }],
    label: "Confirm bar lines",
    done: "Bar lines confirmed.",
  }),
  reset: (): Edit => ({ ops: [{ op: "restore", overrides: {} }], label: "Reset edits", done: "Edits reset." }),
};

// ---- optimistic drawing -------------------------------------------------------------------------------

/** The analysis with moved drops / song starts at their targets and promoted drops solid. */
export function applyOptimistic(a: AnalysisData, list: Optimistic[]): AnalysisData {
  if (!list.length) return a;
  let drops = a.drops;
  let songs = a.songs;
  let parts = a.parts;
  let music = a.music_span;
  for (const o of list) {
    if (o.kind === "edge") parts = moveEdge(parts, o.from, o.to);
    else if (o.kind === "music") music = o.edge === "start" ? [o.to, music[1]] : [music[0], o.to];
    else if (o.kind === "move") drops = drops.map((d) => (Math.abs(d.t - o.from) <= EPS ? { ...d, t: o.to, moved: true, ...(o.confirmed && { confirmed: true }) } : d));
    else if (o.kind === "promote") drops = drops.map((d) => (Math.abs(d.t - o.t) <= EPS ? { ...d, visible: true, promoted: true, ...(o.confirmed && { confirmed: true }) } : d));
    else if (o.kind === "dismiss") drops = drops.map((d) => (Math.abs(d.t - o.t) <= EPS ? { ...d, dismissed: true } : d));
    else
      songs = songs.map((s) => {
        if (Math.abs(s.start - o.from) <= EPS) return { ...s, start: o.to };
        if (Math.abs(s.end - o.from) <= EPS) return { ...s, end: o.to };
        return s;
      });
  }
  if (drops !== a.drops) drops = [...drops].sort((x, y) => x.t - y.t);
  return { ...a, drops, songs, parts, music_span: music };
}

/** The sections with the edge at `from` moved to `to` (the one before ends there, the one after starts there). */
export function moveEdge<P extends { start: number; end: number }>(parts: P[], from: number, to: number): P[] {
  return parts.map((p) => (Math.abs(p.start - from) <= EPS ? { ...p, start: to } : Math.abs(p.end - from) <= EPS ? { ...p, end: to } : p));
}

// ---- rejections ---------------------------------------------------------------------------------------

/** "Not saved: …" for the engine details the Copy table knows; otherwise the engine's own words. */
export function rejectionText(detail: string, edit: Edit, g: Grid): string {
  const text = plainRejection(detail, edit, g);
  return edit.about ? text.replace(/^(Not saved|Couldn't make that change)/, `${edit.about} not saved`) : text;
}

function plainRejection(detail: string, edit: Edit, g: Grid): string {
  const at = edit.target ?? 0;
  if (/already a drop/.test(detail)) {
    const b = snapDownbeat(g, at);
    if (b) return `Not saved: there's already a drop at bar ${b.bar}.`;
  }
  if (/no downbeat near/.test(detail)) return `Not saved: there's no bar line near ${fmtTime(at)}.`;
  if (/off the bar line/.test(detail)) return "Not saved: move the drop onto a bar line first.";
  const short = /music must last at least (\d+) s/.exec(detail);
  if (short) return `Not saved: the music must last at least ${short[1]} seconds.`;
  return `Couldn't make that change: ${detail}`;
}

// ---- undo ---------------------------------------------------------------------------------------------

/** The overrides as a restore snapshot (without the read-only `orphaned` flags). */
export function snapshot(ov: Record<string, Record<string, unknown>[] | undefined>): OverridesSnapshot {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const [k, list] of Object.entries(ov)) out[k] = (list ?? []).map(({ orphaned: _o, ...rest }) => rest);
  return out as OverridesSnapshot;
}

export interface Step {
  label: string;
  /** ms timestamp of the change: the screen merges this stack with the edit's by time */
  at: number;
  before: OverridesSnapshot;
  after: OverridesSnapshot;
}
export interface UndoStack {
  undo: Step[];
  redo: Step[];
}

/** A new step: on top of undo (at most 50), redo cleared. */
export const pushStep = (s: UndoStack, step: Step): UndoStack => ({ undo: [...s.undo, step].slice(-UNDO_MAX), redo: [] });

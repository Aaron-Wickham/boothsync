/**
 * The clip bank's pure rules (Phase 2c UX spec "Add as clip", "Clips tab"): what a selection saves as,
 * whether it is already saved, how a row reads. The bank itself is `useClips`; the engine picks spans,
 * names and ids.
 */
import type { AnalysisData, Clip, ClipOp, EffectiveDrop, EffectivePart, Grid } from "../api/types";
import type { ApiError } from "../api/client";
import type { EditSelection } from "./editSelection";
import { beatPeriod, partLabel, partSong, songAt, songName, type Resolved } from "./songMap";

/** A clip is at least 4 beats (the engine's MIN_BEATS). */
export const CLIP_MIN_BEATS = 4;
export const TOO_SHORT = "A clip needs at least 4 beats.";
export const ENGINE_DOWN = "Reconnecting to the engine…";
export const NO_CLIP_SELECTION = "Select a drop, part or range to add a clip.";
/** the engine's drop match window (clips.py DROP_MATCH_S) */
const DROP_MATCH_S = 0.05;

/** What to save: a drop (the engine picks 8 bars before to 16 after) or a span (a part keeps its name). */
export type ClipSpec = { kind: "drop"; t: number } | { kind: "span"; start: number; end: number; name?: string };

export const specKey = (s: ClipSpec) => (s.kind === "drop" ? `d:${s.t}` : `s:${s.start}:${s.end}`);

export const clipOp = (s: ClipSpec): Extract<ClipOp, { op: "add_drop" | "add_span" }> =>
  s.kind === "drop" ? { op: "add_drop", t: s.t } : { op: "add_span", start: s.start, end: s.end, ...(s.name ? { name: s.name } : {}) };

/** "{Song} · {part label}" ("Song 1 · Build ↗"): a fixed name, so a later rename of the part leaves the clip alone. */
export function partClipName(a: AnalysisData, p: EffectivePart): string | undefined {
  const s = partSong(a, p);
  return s ? `${songName(s.song, s.index)} · ${partLabel(p)}` : undefined;
}

export const dropSpec = (d: EffectiveDrop): ClipSpec => ({ kind: "drop", t: d.t });
export const partSpec = (a: AnalysisData, p: EffectivePart): ClipSpec => ({ kind: "span", start: p.start, end: p.end, name: partClipName(a, p) });
export const rangeSpec = (start: number, end: number): ClipSpec => ({ kind: "span", start, end });

/** The spec of what the side panel shows: a visible drop, a part, a song map range, a range of shots. A single shot, a possible drop and the rest: null. */
export function specFor(a: AnalysisData | null, sel: Resolved | null, editSel: EditSelection | null): ClipSpec | null {
  if (editSel) return editSel.kind === "range" ? rangeSpec(editSel.start, editSel.end) : null;
  if (!a || !sel) return null;
  if (sel.kind === "drop") return dropSpec(sel.drop);
  if (sel.kind === "part") return partSpec(a, sel.part);
  if (sel.kind === "range") return rangeSpec(sel.start, sel.end);
  return null;
}

/** A span under 4 beats cannot be a clip. A drop's span is always the engine's. */
export function tooShort(s: ClipSpec, grid: Grid | null): boolean {
  if (s.kind === "drop" || !grid) return false;
  return s.end - s.start < CLIP_MIN_BEATS * beatPeriod(grid) - 1e-6;
}

/** The clip already saved for this spec: a drop by its time, a span by its ends (±1 frame). */
export function existingClip(clips: Clip[], s: ClipSpec, a: AnalysisData | null, frame: number): Clip | null {
  if (s.kind === "drop") {
    const d = a?.drops.find((x) => Math.abs(x.t - s.t) < 1e-6);
    const near = (t: number | null) => t !== null && (Math.abs(t - s.t) <= DROP_MATCH_S || (d?.anchor_t != null && Math.abs(t - d.anchor_t) <= DROP_MATCH_S));
    return clips.find((c) => c.source === "drop" && near(c.drop_t)) ?? null;
  }
  const tol = Math.max(frame, 1e-3);
  return clips.find((c) => c.source === "span" && Math.abs(c.start - s.start) <= tol && Math.abs(c.end - s.end) <= tol) ?? null;
}

/** H:MM:SS, whole seconds (the list; the range inspector has the milliseconds). */
export function hms(t: number): string {
  const s = Math.max(0, Math.floor(t + 1e-6));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

/** "Song 1", "Song A → Song B", or "Song unknown". */
export function clipSong(c: Clip, a: AnalysisData | null): string {
  if (a) {
    const first = songAt(a, c.start);
    const last = songAt(a, Math.max(c.start, c.end - 1e-3));
    if (first && last && first.index !== last.index) return `${songName(first.song, first.index)} → ${songName(last.song, last.index)}`;
  }
  return c.song_label || "Song unknown";
}

/** "24 bars", or "{s} s" when the grid is unsure over the clip. */
export function clipLength(c: Clip, a: AnalysisData | null): string {
  const unsure = !!a && a.grid.unsure.some(([s, e]) => s < c.end && e > c.start);
  if (unsure || c.bars === null) return `${Math.round(c.end - c.start)} s`;
  return `${c.bars} bars`;
}

export const clipFacts = (c: Clip, a: AnalysisData | null) => `${clipSong(c, a)} · ${clipLength(c, a)} · ${hms(c.start)}–${hms(c.end)}`;

/** The row button's accessible name. */
export const clipLabel = (c: Clip, a: AnalysisData | null) =>
  `${c.name}, ${clipSong(c, a)}, ${clipLength(c, a)}, ${hms(c.start)} to ${hms(c.end)}${c.drop_missing ? ", its drop is gone from the song map" : ""}`;

/** Does a selection's span equal the clip's (±1 frame)? That clip is the "current" one. */
export const sameSpan = (c: Clip, start: number, end: number, frame: number) =>
  Math.abs(c.start - start) <= Math.max(frame, 1e-3) && Math.abs(c.end - end) <= Math.max(frame, 1e-3);

/** Why an add failed, in words that say what to do. */
export function addFailure(e: ApiError | null): string {
  if (e?.status === 400) {
    if (/no drop at/i.test(e.detail)) return "Couldn't add the clip. The drop moved. Select it again.";
    if (/beat grid/i.test(e.detail)) return "Couldn't add the clip. The song map isn't ready yet.";
    return /longer|short|beats?/i.test(e.detail) ? TOO_SHORT : "Couldn't add the clip. Pick a range inside the set.";
  }
  if (e?.status === 409) return "Couldn't add the clip. The song map isn't ready yet.";
  return "Couldn't add the clip.";
}

export const NAME_TOO_LONG = "Not saved. Names can be up to 80 characters.";
/** Why a rename failed. */
export const renameFailure = (e: ApiError | null) => (e?.status === 400 ? NAME_TOO_LONG : "Not saved.");

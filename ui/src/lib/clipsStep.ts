/**
 * The Clips step's words and rules: what each card says about its clip, which clips can be saved, and when the
 * step is done. The bank itself is `useClips`.
 */
import { ApiError } from "../api/client";
import type { Clip, ClipsExportResult } from "../api/types";
import { plural } from "./editPanel";
import { CHANGE_TIMEOUT_COPY } from "./errors";
import type { ErrorWords } from "./exportPanel";
import { runningPct } from "./jobs";
import { formatDuration, formatPlace } from "./timecode";
import type { RenderState } from "./useRenders";
import type { DotKind } from "../ui/StatusDot";

/** A length: m:ss, whole seconds floored as the engine's `mmss`; h:mm:ss from an hour up, like every time in the app. */
export const mmss = (t: number): string => formatDuration(Math.floor(t + 1e-6));

/** "0:42": a clip's length on its tile (its bars are in the open clip). */
export const clipTime = (c: Clip) => mmss(c.seconds);

/** "Too short: 0:11" / "Too long for a Reel: 1:24" (the engine's skip reason too); null for a clip of 15–60 s. */
export const lengthWords = (c: Clip) => (c.in_range ? null : c.seconds < 15 ? `Too short: ${mmss(c.seconds)}` : `Too long for a Reel: ${mmss(c.seconds)}`);

/** Best first (the engine's rank: how big the drop lands, the build into it), then the clips without a rank in set order. */
export const bestFirst = (a: Clip, b: Clip) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) || a.start - b.start || a.end - b.end;

/** A tile's name in two parts: the song, and what follows its last " · " ("Drop 2", "0:12–1:36"), which a long song must never hide. */
export function tileName(name: string): { song: string; part: string } {
  const at = name.lastIndexOf(" · ");
  return at > 0 ? { song: name.slice(0, at), part: name.slice(at + 3) } : { song: name, part: "" };
}

/** The automatic name a clip left empty goes back to: "{Song} · Drop {n}", or "Drop at m:ss" once its drop is gone. */
export function clipAutoName(c: Clip): string {
  if (c.auto_name) return c.name;
  if (c.source === "drop" && c.song_label && c.drop_n !== null) return `${c.song_label} · Drop ${c.drop_n}`;
  if (c.source === "drop" && c.drop_t !== null) return `Drop at ${formatPlace(c.drop_t)}`;
  return c.name;
}

/** How the clip was last saved, while nothing in it changed since: its own video, or inside a Premiere file. */
export function savedAs(c: Clip): "video" | "premiere" | null {
  if (c.export_state !== "current") return null;
  return c.last_export?.path.toLowerCase().endsWith(".mp4") ? "video" : "premiere";
}

/** A clip whose cuts are out of date, but whose length is fine: one click (Re-cut) puts it right. */
export const needsRecut = (c: Clip) => c.stale && c.in_range;

/** What a card says about its clip. `dot` is its colour, `text` always says it in words. */
export interface CardState {
  kind: "recutting" | "waiting" | "saving" | "failed" | "length" | "recut" | "saved" | "changed" | "ready";
  text: string;
  dot: DotKind;
}
/** What this visit knows beyond the clip itself: a re-cut under way, and the video being saved (lib/useRenders). */
export interface CardWork {
  recutting?: boolean;
  recutFailed?: boolean;
  render?: Pick<RenderState, "job" | "starting" | "error">;
}

/**
 * A card's state: what is happening now, then what went wrong, then what stops it (its length, out-of-date cuts),
 * then whether it is saved. A video saved a moment ago counts even where the engine never marked the clip.
 */
export function cardState(c: Clip, w: CardWork = {}): CardState {
  if (w.recutting) return { kind: "recutting", text: "Re-cutting…", dot: "running" };
  const job = w.render?.job ?? null;
  if (w.render?.starting || job?.status === "queued") return { kind: "waiting", text: "Waiting to save", dot: "running" };
  if (job?.status === "running") return { kind: "saving", text: `Saving ${runningPct(job.progress)}%`, dot: "running" };
  if (w.recutFailed) return { kind: "failed", text: "Couldn't re-cut", dot: "failed" };
  const length = lengthWords(c);
  if (length) return { kind: "length", text: length, dot: "review" };
  if (c.stale) return { kind: "recut", text: "Needs a re-cut", dot: "review" };
  if (w.render?.error || job?.status === "failed") return { kind: "failed", text: "Couldn't save", dot: "failed" };
  if (c.export_state === "changed") return { kind: "changed", text: "Changed since saved", dot: "review" };
  const as = savedAs(c);
  if (as === "video" || job?.status === "done") return { kind: "saved", text: "Saved", dot: "ok" };
  if (as === "premiere") return { kind: "saved", text: "In a Premiere file", dot: "ok" };
  return { kind: "ready", text: "Not saved yet", dot: "idle" };
}

/** The words over a card's picture: the best clip to post first, then the next two when there are enough to choose from. */
export function pickWord(c: Clip, clips: Clip[]): string | null {
  const ranked = clips.filter((x) => typeof x.rank === "number").length;
  if (typeof c.rank !== "number" || ranked < 2) return null;
  if (c.rank === 1) return "Best pick";
  return ranked >= 5 && c.rank <= 3 ? "Strong pick" : null;
}

/** Where a clip comes from, for a card whose name was changed (an automatic name already says it): "Song 3, drop 2". */
export function clipSource(c: Clip): string | null {
  if (c.auto_name || !c.song_label) return null;
  const from = c.source === "drop" && c.drop_n !== null ? `${c.song_label}, drop ${c.drop_n}` : c.song_label;
  return from.toLowerCase() === c.name.toLowerCase() ? null : from;
}

/** What can be saved or exported now: clips of 15–60 s whose edit is not stale (the engine skips the rest). */
export const exportableClips = (clips: Clip[]) => clips.filter((c) => c.in_range && !c.stale);

/** Why Save this clip is off (shown under it), null when it can go. `stale` is the clip's edit as last read. */
export function exportThisWhy(c: Clip, stale: boolean): string | null {
  return lengthWords(c) ?? (c.stale || stale ? "Re-cut it first: the song map or sync changed." : null);
}

/** A clip the engine left out of an export, in plain words: "“Song 1 · 0:12–1:36” is left out (Too long for a Reel: 1:24)." */
export const skippedLine = (s: ClipsExportResult["skipped"][number]) => `“${s.name}” is left out (${s.reason}).`;

/**
 * True when the bank changed in a way an export result no longer describes: a clip added, removed or moved, renamed,
 * its fade out or settings changed, or it became stale or "Changed since export". The export's own marks (Exported,
 * `last_export`, an edit copied from the set) are not a change.
 */
export function clipsChangedSince(before: Clip[], after: Clip[]): boolean {
  if (before.length !== after.length) return true;
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  return after.some((c, i) => {
    const b = before[i];
    return (
      b.id !== c.id ||
      b.start !== c.start ||
      b.end !== c.end ||
      b.name !== c.name ||
      b.fade_out_s !== c.fade_out_s ||
      (b.poster_t ?? null) !== (c.poster_t ?? null) ||
      (!b.stale && c.stale) ||
      (b.export_state !== "changed" && c.export_state === "changed") ||
      (b.edit_settings !== null && !same(b.edit_settings, c.edit_settings)) ||
      (b.effect_settings !== null && !same(b.effect_settings, c.effect_settings))
    );
  });
}

/** The clip's fade out: 0 to 4 s in steps of 0.5. */
export const FADE_OUT_MAX_S = 4;
export const FADE_OUT_STEP_S = 0.5;
/** Why the fade out's − or + stopped. */
export const FADE_OUT_FLOOR = "No fade: the music runs to the end.";
export const FADE_OUT_CEIL = "4 s at most.";

/** Done (✓) once there is a clip and every clip has been exported since it last changed. */
export const clipsStepDone = (clips: Clip[]) => clips.length > 0 && clips.every((c) => c.export_state === "current");

export const NO_CAMERA_IN_TIME = "No camera is in time yet. Sync one, then export.";

const EXPORT_WORDS: Record<string, string> = {
  nothing_to_export: "No clip can go yet: each card says why.",
  no_synced_camera: NO_CAMERA_IN_TIME,
  master_offline: "The music is offline. Reconnect it, then export.",
  folder_missing: "The folder isn't there. Connect its drive, or change where it saves on Export.",
};

/** A refused or failed clips export: the known refusals in plain words; anything else says to try again, with the engine's words for Details. */
export function clipsExportErrorText(e: unknown): ErrorWords {
  if (!(e instanceof ApiError)) return { text: "Couldn't export. Try again.", raw: e instanceof Error ? e.message : String(e) };
  if (e.code === "timeout") return { text: "The export took too long and was stopped. Try again.", raw: null };
  if (e.status === 0) return { text: "BoothSync isn't responding. Try again in a moment.", raw: null };
  // the engine says whether it is running or failed
  const known = e.code === "no_analysis" ? e.detail || "Wait for the music analysis to finish, then export." : EXPORT_WORDS[e.code];
  return known ? { text: known, raw: null } : { text: "Couldn't export. Try again.", raw: e.detail ? `${e.code}: ${e.detail}` : e.code };
}

/** Why clips can't be saved now. */
export const NOTHING_TO_SAVE = "No clip can be saved yet: each card says why.";

export const NO_DROPS_YET = "No drops yet. Find drops first.";

/**
 * What "Add a clip for every drop" did, said aloud (its answer's `added` list); null when the answer has no list.
 * `clips` is the bank after it: nothing added and no clip on a drop means the set has no drops yet.
 */
export function addEveryDropText(added: Clip["id"][] | string | null, clips: Clip[]): string | null {
  if (!Array.isArray(added)) return null;
  if (added.length) return `Added ${plural(added.length, "clip")}.`;
  return clips.some((c) => c.source === "drop" && !c.drop_missing) ? "Every drop already has a clip." : NO_DROPS_YET;
}

/** Why "Add a clip for every drop" was refused: a plain reason where trying again can't help, else "Try again". */
export function addEveryDropError(e: ApiError | null): string {
  if (e?.code === "no_analysis") return "Wait for the music analysis to finish, then add the clips.";
  if (e?.code === "timeout") return CHANGE_TIMEOUT_COPY;
  if (e?.status === 0) return "BoothSync isn't responding. Try again in a moment.";
  if (e?.code === "invalid_op" && e.detail) return e.detail; // the engine's plain reason (the bank is full)
  return "Couldn't add the clips. Try again.";
}

/** The lengths several clips can be given at once (s): a clip is 15 to 60 seconds. */
export const CLIP_LENGTHS = [15, 30, 45, 60];
/** a clip this much under one of them has it: it ends on the last bar line before (a bar of slow music is about 3 s) */
const UNDER_S = 3.5;
/** The length they all have, if they have one. */
export const lengthOf = (clips: Clip[]): number | null => CLIP_LENGTHS.find((v) => clips.length > 0 && clips.every((c) => c.seconds <= v + 0.01 && c.seconds > v - UNDER_S)) ?? null;

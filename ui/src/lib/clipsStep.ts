/**
 * The Clips step's words and rules (spec §5, §5.1): the strip, each row's state, which clips Export all takes and
 * why the rest are left out, and when the step is done. The bank itself is `useClips`.
 */
import { ApiError } from "../api/client";
import type { Clip, ClipsExportResult } from "../api/types";
import { plural } from "./editPanel";
import { CHANGE_TIMEOUT_COPY } from "./errors";
import type { ErrorWords } from "./exportPanel";

/** m:ss, whole seconds floored (the engine's `mmss`, so a row reads as the export's reason does). */
export function mmss(t: number): string {
  const s = Math.max(0, Math.floor(t + 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "0:42 · 24 bars"; the time alone when the bars are unknown. */
export const clipLengthLine = (c: Clip) => (c.bars === null ? mmss(c.seconds) : `${mmss(c.seconds)} · ${plural(c.bars, "bar")}`);

export type RowTone = "ok" | "warn" | "muted";

/** "Too short: 0:11" / "Too long for a Reel: 1:24" (the engine's skip reason too); null for a clip of 15–60 s. */
export const lengthWords = (c: Clip) => (c.in_range ? null : c.seconds < 15 ? `Too short: ${mmss(c.seconds)}` : `Too long for a Reel: ${mmss(c.seconds)}`);

/** A row's state: its length first (a clip outside 15–60 s can't go), then a stale edit, then the export. */
export function clipRowState(c: Clip): { text: string; tone: RowTone } {
  const length = lengthWords(c);
  if (length) return { text: length, tone: "warn" };
  if (c.stale) return { text: "Needs a fresh cut", tone: "warn" };
  if (c.export_state === "current") return { text: "Exported", tone: "ok" };
  if (c.export_state === "changed") return { text: "Changed since export", tone: "warn" };
  return { text: "Not exported yet", tone: "muted" };
}

/** What Export all takes: clips of 15–60 s whose edit is not stale (the engine skips the rest). */
export const exportableClips = (clips: Clip[]) => clips.filter((c) => c.in_range && !c.stale);

/** Why Export all leaves a clip out ("“Song 1 · 0:12–1:36” is left out: it's longer than 60 s."), null when it goes. */
export function leftOutLine(c: Clip): string | null {
  const why = !c.in_range ? (c.seconds < 15 ? "it's shorter than 15 s." : "it's longer than 60 s.") : c.stale ? "it needs a fresh cut first." : null;
  return why && `“${c.name}” is left out: ${why}`;
}

/** Why Export this clip is off (shown under it), null when it can go. `stale` is the clip's edit as last read. */
export function exportThisWhy(c: Clip, stale: boolean): string | null {
  return lengthWords(c) ?? (c.stale || stale ? "Re-cut it first: something in it changed." : null);
}

/** Under a disabled Export all clips (0). */
export const NOTHING_TO_EXPORT = "No clip can go yet: the list says why.";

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

export type ClipsStripState = { kind: "no-analysis" } | { kind: "empty" } | { kind: "list"; count: number } | { kind: "open" } | { kind: "exported" };

const LIST_BODY = "Each clip is its own vertical edit: changing a clip never changes your full set.";

/** The strip's title and line; `link` is a step to offer. Never an accent button: the panel holds the one. */
export function clipsStrip(s: ClipsStripState): { title: string; body: string; link?: "drops" } {
  switch (s.kind) {
    case "no-analysis":
      return { title: "Find your drops first", body: "Each clip starts around a drop.", link: "drops" };
    case "empty":
      return { title: "No clips yet", body: LIST_BODY };
    case "list":
      return { title: plural(s.count, "clip"), body: LIST_BODY };
    case "open":
      return { title: "1080×1920 · what Premiere gets", body: "The lit window is exactly what Premiere gets: 1080×1920, with this clip’s own cuts and Motion." };
    case "exported":
      return { title: "Exported · in Premiere, File › Import", body: "Change a clip and export again: each export is a new file." };
  }
}

const EXPORT_WORDS: Record<string, string> = {
  nothing_to_export: "No clip can go yet: each one is left out, and the list says why.",
  no_analysis: "Wait for the music analysis to finish, then export.",
  no_synced_camera: "No camera is synced yet. Sync one, then export.",
  master_offline: "The master audio is offline. Reconnect it, then export.",
};

/** A refused or failed clips export: the known refusals in plain words; anything else says to try again, with the engine's words for Details. */
export function clipsExportErrorText(e: unknown): ErrorWords {
  if (!(e instanceof ApiError)) return { text: "Couldn't export. Try again.", raw: e instanceof Error ? e.message : String(e) };
  if (e.code === "timeout") return { text: "The export took too long and was stopped. Try again.", raw: null };
  if (e.status === 0) return { text: "Can't reach the engine. Try again once it's back.", raw: null };
  const known = EXPORT_WORDS[e.code];
  return known ? { text: known, raw: null } : { text: "Couldn't export. Try again.", raw: e.detail ? `${e.code}: ${e.detail}` : e.code };
}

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
  if (e?.status === 0) return "Can't reach the engine. Try again once it's back.";
  if (e?.code === "invalid_op" && e.detail) return e.detail; // the engine's plain reason (the bank is full)
  return "Couldn't add the clips. Try again.";
}

/** The newest export among the clips (what Show in Finder opens once every clip is exported). */
export function latestClipExport(clips: Clip[]): string | null {
  let best: { path: string; at: string } | null = null;
  for (const c of clips) if (c.last_export && (!best || c.last_export.at > best.at)) best = c.last_export;
  return best?.path ?? null;
}

/**
 * The Clips step's words and rules (spec §5, §5.1): the strip, each row's state, which clips Export all takes and
 * why the rest are left out, and when the step is done. The bank itself is `useClips`.
 */
import { ApiError } from "../api/client";
import type { Clip } from "../api/types";
import { plural } from "./editPanel";

/** m:ss, whole seconds floored (the engine's `mmss`, so a row reads as the export's reason does). */
export function mmss(t: number): string {
  const s = Math.max(0, Math.floor(t + 1e-6));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "0:42 · 24 bars"; the time alone when the bars are unknown. */
export const clipLengthLine = (c: Clip) => (c.bars === null ? mmss(c.seconds) : `${mmss(c.seconds)} · ${plural(c.bars, "bar")}`);

export type RowTone = "ok" | "warn" | "muted";

/** A row's state: its length first (a clip outside 15–60 s can't go), then a stale edit, then the export. */
export function clipRowState(c: Clip): { text: string; tone: RowTone } {
  if (!c.in_range) return { text: c.seconds < 15 ? `Too short: ${mmss(c.seconds)}` : `Too long for a Reel: ${mmss(c.seconds)}`, tone: "warn" };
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

/** Done (✓) once there is a clip and every clip has been exported since it last changed. */
export const clipsStepDone = (clips: Clip[]) => clips.length > 0 && clips.every((c) => c.export_state === "current");

export type ClipsStripState = { kind: "no-analysis" } | { kind: "empty" } | { kind: "list"; count: number } | { kind: "open" } | { kind: "exported" };

const LIST_BODY = "Each clip is its own vertical edit: changing a clip never changes your full set.";

/** The strip's title and line; `link` is a step to offer. Never an amber button: the panel holds the one. */
export function clipsStrip(s: ClipsStripState): { title: string; body: string; link?: "drops" } {
  switch (s.kind) {
    case "no-analysis":
      return { title: "Find your drops first.", body: "Each clip starts around a drop.", link: "drops" };
    case "empty":
      return { title: "Make a clip for each drop, or drag across the timeline and press C.", body: LIST_BODY };
    case "list":
      return { title: `${plural(s.count, "clip")}. Open one to set its length, cuts and framing, then export.`, body: LIST_BODY };
    case "open":
      return { title: "Set the length on the beat, frame each camera, then export.", body: "The lit window is exactly what Premiere gets: 1080×1920, with this clip’s own cuts and Motion." };
    case "exported":
      return { title: "Exported. Open Premiere and choose File › Import.", body: "Change a clip and export again: each export is a new file." };
  }
}

const EXPORT_WORDS: Record<string, string> = {
  nothing_to_export: "No clip can go yet: each one is left out, and the list says why.",
  no_analysis: "Wait for the music analysis to finish, then export.",
  no_synced_camera: "No camera is synced yet. Sync one, then export.",
  master_offline: "The master audio is offline. Reconnect it, then export.",
};

/** A refused or failed clips export, in plain words. */
export function clipsExportErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return "Can't reach the engine. Try again once it's back.";
    if (EXPORT_WORDS[e.code]) return EXPORT_WORDS[e.code];
  }
  return "Couldn't export. Try again.";
}

/** What "Add a clip for every drop" did, said aloud. */
export const addEveryDropText = (added: number) => (added === 0 ? "Every drop already has a clip." : `Added ${plural(added, "clip")}.`);

/** The newest export among the clips (what Show in Finder opens once every clip is exported). */
export function latestClipExport(clips: Clip[]): string | null {
  let best: { path: string; at: string } | null = null;
  for (const c of clips) if (c.last_export && (!best || c.last_export.at > best.at)) best = c.last_export;
  return best?.path ?? null;
}

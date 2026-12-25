import type { Project, SyncReason, SyncResult } from "../api/types";
import { recordingLabel, stemText } from "./recordingLabel";
import { soundRows } from "./roomSound";

/** Statuses where a warning is still an open question; once decided or fine, a row stays quiet. */
const OPEN = new Set(["needs_review", "manual_required", "pending"]);

export const isOpen = (sync: SyncResult | undefined): boolean => !!sync && OPEN.has(sync.status);

/** The first warning, whatever the status. */
export const firstWarn = (sync: SyncResult | undefined): SyncReason | null => sync?.reasons?.find((r) => r.level === "warn") ?? null;

/** The reason worth a row's one line: the first warning, only while the result is still open. */
export const openWarn = (sync: SyncResult | undefined): SyncReason | null => (isOpen(sync) ? firstWarn(sync) : null);

/** A fine row placed from the camera clock gets a quiet note instead of a line. */
export const placedByClock = (sync: SyncResult | undefined): boolean =>
  !!sync && !OPEN.has(sync.status) && sync.reasons.some((r) => r.code === "placed_by_clock");

/** Engine shorts that still use old words ("check points"); the UI says "spots". */
const PLAIN_SHORT: Record<string, string> = {
  "Check points disagree": "Spots along the recording disagree",
  "Short clip, few check points": "Short clip: check it's in time",
  "Music repeats; match unsure": "The music repeats: check the spot",
};
const plainShort = (short: string): string => PLAIN_SHORT[short] ?? short;

/** The engine's short in the screen's words, plus the referenced recording's camera and name when the reason has one. */
export function reasonText(reason: SyncReason, project: Project): string {
  const short = plainShort(reason.short);
  if (!reason.ref_recording_id) return short;
  for (const cam of soundRows(project)) {
    const rec = cam.recordings.find((r) => r.id === reason.ref_recording_id);
    if (rec) return `${short} · ${cam.label} ${stemText(recordingLabel(rec, cam, project))}`;
  }
  return short;
}

/** The user already decided: "ok" or "manual" after a decision, with warnings still on file. */
export const checkedByUser = (sync: SyncResult | undefined): boolean =>
  !!sync && !OPEN.has(sync.status) && sync.decision_rev > 0 && sync.reasons.some((r) => r.level === "warn");

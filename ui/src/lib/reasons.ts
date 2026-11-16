import type { Project, SyncReason, SyncResult } from "../api/types";
import { recordingLabel, stemText } from "./recordingLabel";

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

/** The engine's short, plus the referenced recording's camera and name when the reason has one. Formatting only. */
export function reasonText(reason: SyncReason, project: Project): string {
  if (!reason.ref_recording_id) return reason.short;
  for (const cam of project.cameras) {
    const rec = cam.recordings.find((r) => r.id === reason.ref_recording_id);
    if (rec) return `${reason.short} · ${cam.label} ${stemText(recordingLabel(rec, cam, project))}`;
  }
  return reason.short;
}

/** The user already decided: "ok" or "manual" after a decision, with warnings still on file. */
export const checkedByUser = (sync: SyncResult | undefined): boolean =>
  !!sync && !OPEN.has(sync.status) && sync.decision_rev > 0 && sync.reasons.some((r) => r.level === "warn");

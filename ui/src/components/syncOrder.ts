import type { Project, Recording, SyncResult } from "../api/types";
import { soundRows } from "../lib/roomSound";

/** When a recording was shot, by the camera's own clock (ms), or null when the file doesn't say. */
const clock = (r: Recording): number | null => {
  const t = r.media[0]?.creation_time;
  const ms = t ? Date.parse(t) : NaN;
  return Number.isFinite(ms) ? ms : null;
};
/** Where a recording starts on the master (seconds), or null when it has no result yet. */
const placed = (s: SyncResult | undefined): number | null => (s && s.status !== "pending" ? s.offset_s + s.nudge_s : null);

/**
 * The Sync list's order: cameras as on Import, and each camera's recordings in the order they were shot (the
 * camera's clock; where a file has none, where each sits on the master; else as imported). A recording that
 * needs a listen is marked, not moved, so a card is always where the set's own order puts it.
 */
export function listOrder(project: Project): string[] {
  return soundRows(project).flatMap((c) => {
    const recs = c.recordings.map((r, i) => ({ id: r.id, i, clock: clock(r), at: placed(project.sync[r.id]) }));
    const key = recs.every((r) => r.clock !== null) ? "clock" : recs.every((r) => r.at !== null) ? "at" : null;
    if (key) recs.sort((a, b) => a[key]! - b[key]! || a.i - b.i);
    return recs.map((r) => r.id);
  });
}

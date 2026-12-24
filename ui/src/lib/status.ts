import type { SyncResult, SyncStatus } from "../api/types";
import type { DotKind } from "../ui/StatusDot";

export type DisplayStatus = SyncStatus | "offline" | "running" | "failed";

const LABELS: Record<DisplayStatus, string> = {
  ok: "Synced",
  needs_review: "Needs review",
  manual_required: "Needs offset",
  manual: "Set by hand",
  pending: "Not synced",
  offline: "Offline",
  running: "Running",
  failed: "Failed",
};

const CLASSES: Record<DisplayStatus, DotKind | "manual"> = {
  ok: "ok",
  manual: "ok",
  needs_review: "review",
  manual_required: "manual",
  pending: "offline",
  offline: "offline",
  running: "running",
  failed: "failed",
};

export const statusLabel = (s: DisplayStatus): string => LABELS[s];
/** Import's wording (Phase 2): "Needs a listen" for needs_review; Timeline keeps statusLabel until it is redesigned. */
export const importStatusLabel = (s: DisplayStatus): string => (s === "needs_review" ? "Needs a listen" : s === "manual_required" ? "Line up by hand" : LABELS[s]);
/** Sync screen wording (Phase 3). */
const SYNC_LABELS: Record<DisplayStatus, string> = {
  ok: "Synced",
  needs_review: "Needs a listen",
  manual_required: "Line up by hand",
  manual: "Set by hand",
  pending: "Not synced",
  offline: "Offline",
  running: "Syncing…",
  failed: "Sync failed",
};
export const syncStatusLabel = (s: DisplayStatus): string => SYNC_LABELS[s];
/** The `.badge.<class>` colour for a status. */
export const statusClass = (s: DisplayStatus): string => CLASSES[s];

/** The dot beside a sync status's words. */
export const statusDot = (s: DisplayStatus): DotKind => (CLASSES[s] === "manual" ? "review" : CLASSES[s]);

/** True when a recording's sync needs the user: review, no offset, or its sync job failed. */
export function needsAttention(result: SyncResult | undefined, syncJobFailed = false): boolean {
  return syncJobFailed || result?.status === "needs_review" || result?.status === "manual_required";
}

function rank(result: SyncResult | undefined, failed: boolean): number {
  const status = result?.status ?? "pending";
  if (status === "manual_required") return 0;
  if (status === "needs_review") return 1;
  if (failed) return 2;
  if (status === "pending") return 3;
  if (status === "manual") return 4;
  return 5;
}

/** Comparator: most urgent first, then lowest confidence first. */
export function attentionOrder(
  a: SyncResult | undefined,
  b: SyncResult | undefined,
  aFailed = false,
  bFailed = false,
): number {
  return rank(a, aFailed) - rank(b, bFailed) || (a?.confidence ?? 0) - (b?.confidence ?? 0);
}

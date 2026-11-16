import type { SyncReason, SyncResult } from "../api/types";

/** The reason worth a row's one line: the first warning. Info reasons never show on a row. */
export const firstWarn = (sync: SyncResult | undefined): SyncReason | null => sync?.reasons?.find((r) => r.level === "warn") ?? null;

import type { ReactNode } from "react";

/** quiet: a plain word, no status colour ("Best" on a clip). */
export type BadgeTone = "quiet" | "ok" | "review" | "manual" | "offline" | "running" | "failed";

export function Badge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

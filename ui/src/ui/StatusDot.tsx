export type DotKind = "ok" | "review" | "failed" | "offline" | "running" | "rec" | "idle";

/** A 6px status dot. Its meaning is always in words too: the text beside it, or `label` where there is none. `rec` is only for a live recording; `idle` is plain gray, for nothing to do. */
export function StatusDot({ kind, label }: { kind: DotKind; label?: string }) {
  return <span className={`status-dot ${kind}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

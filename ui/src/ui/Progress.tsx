/** A 4px bar named `label`. `value` is 0-1, or null when indeterminate. */
export function Progress({ label, value, message, failed }: { label: string; value: number | null; message?: string; failed?: boolean }) {
  const pct = value == null ? null : Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div className={`progress${failed ? " failed" : ""}`}>
      <div
        className={`progress-bar${pct == null ? " indeterminate" : ""}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
      >
        <span style={pct == null ? undefined : { width: `${pct}%` }} />
      </div>
      {message && <div className="progress-msg">{message}</div>}
    </div>
  );
}

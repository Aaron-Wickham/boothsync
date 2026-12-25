import type { Job } from "../api/types";
import { jobErrorReason } from "../lib/errors";

/** A 4px bar. `label` names it for assistive tech; pass none for a decorative mini bar. */
export function ProgressBar({ pct, label }: { pct: number; label?: string }) {
  const clamped = Math.round(Math.min(100, Math.max(0, pct)));
  return (
    <div
      className="progress-bar"
      {...(label
        ? { role: "progressbar", "aria-label": label, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": clamped }
        : { "aria-hidden": true })}
    >
      <span style={{ width: `${clamped}%` }} />
    </div>
  );
}

export default function JobProgress({ job, label }: { job: Job; label?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, job.progress)) * 100);
  const failed = job.status === "failed";
  const text = failed ? jobErrorReason(job) : job.message || (job.status === "queued" ? "Queued" : "");
  return (
    <div className={`progress${failed ? " failed" : ""}`}>
      <ProgressBar pct={pct} label={label ?? job.kind} />
      <div className="progress-msg">{text}</div>
    </div>
  );
}

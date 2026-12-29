import type { Job } from "../api/types";
import { jobErrorReason } from "../lib/errors";
import { runningPct } from "../lib/jobs";
import { leftText } from "../lib/timeLeft";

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

/** A job's bar, with what it is doing under it; `minutes` (when known): how far it is and the time left, in its place. */
export default function JobProgress({ job, label, minutes }: { job: Job; label?: string; minutes?: number | null }) {
  const pct = job.status === "done" ? 100 : runningPct(job.progress);
  const failed = job.status === "failed";
  const text = failed ? jobErrorReason(job) : minutes != null ? `${pct}%, ${leftText(minutes).toLowerCase()}` : job.message || (job.status === "queued" ? "Queued" : "");
  return (
    <div className={`progress${failed ? " failed" : ""}`}>
      <ProgressBar pct={pct} label={label ?? job.kind} />
      <div className="progress-msg">{text}</div>
    </div>
  );
}

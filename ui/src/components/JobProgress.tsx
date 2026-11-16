import type { Job } from "../api/types";

export default function JobProgress({ job }: { job: Job }) {
  const pct = Math.round(Math.min(1, Math.max(0, job.progress)) * 100);
  const failed = job.status === "failed";
  const text = failed ? (job.error ?? "Failed") : job.message || (job.status === "queued" ? "Queued" : "");
  return (
    <div className={`progress${failed ? " failed" : ""}`}>
      <div
        className="progress-bar"
        role="progressbar"
        aria-label={`${job.kind} ${job.target ?? ""}`.trim()}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="progress-msg">{text}</div>
    </div>
  );
}

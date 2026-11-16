import { useId, useState, type RefObject } from "react";
import { api, ApiError } from "../api/client";
import type { Job, Project } from "../api/types";
import JobProgress, { ProgressBar } from "../components/JobProgress";
import { jobTitle, type JobStats } from "../lib/jobs";

interface Props {
  stats: JobStats;
  jobs: Job[];
  project: Project | null;
  open: boolean;
  onToggle: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onJobChanged: (job: Job) => void;
  readOnly: boolean;
}

function label(stats: JobStats): string {
  if (stats.active > 0) {
    const eta = stats.etaMin != null ? ` · ~${stats.etaMin} min` : "";
    return `${stats.active} ${stats.active === 1 ? "job" : "jobs"} · ${stats.pct}%${eta}`;
  }
  return stats.failed > 0 ? "" : "No jobs";
}

export default function JobsButton({ stats, jobs, project, open, onToggle, buttonRef, onJobChanged, readOnly }: Props) {
  const popId = useId();
  const [error, setError] = useState<string | null>(null);
  const { groups } = stats;

  async function act(fn: () => Promise<Job>) {
    setError(null);
    try {
      onJobChanged(await fn());
    } catch (e) {
      setError(e instanceof ApiError ? e.detail || e.code : String(e));
    }
  }

  const row = (j: Job, action: "cancel" | "retry" | null) => {
    const title = jobTitle(j, project);
    return (
      <li key={j.id} className="job-row">
        <span className="job-title">{title}</span>
        {(j.status === "running" || j.status === "queued" || j.status === "failed") && (
          <div className="job-line">
            <JobProgress job={j} />
            {j.status !== "failed" && <span className="mono muted">{Math.round(j.progress * 100)}%</span>}
            {action === "cancel" && (
              <button className="btn ghost" disabled={readOnly} aria-label={`Cancel ${title}`} onClick={() => act(() => api.cancelJob(j.id))}>
                Cancel
              </button>
            )}
            {action === "retry" && (
              <button className="btn ghost" disabled={readOnly} aria-label={`Retry ${title}`} onClick={() => act(() => api.retryJob(j.id))}>
                Retry
              </button>
            )}
          </div>
        )}
        {j.status === "cancelled" && (
          <div className="job-line">
            <span className="progress-msg grow">Cancelled</span>
            <button className="btn ghost" disabled={readOnly} aria-label={`Retry ${title}`} onClick={() => act(() => api.retryJob(j.id))}>
              Retry
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <>
      <button
        ref={buttonRef}
        className="btn jobs-btn"
        aria-expanded={open}
        aria-controls={popId}
        aria-haspopup="dialog"
        onClick={onToggle}
      >
        {stats.active > 0 && (
          <span className="mini">
            <ProgressBar pct={stats.pct} />
          </span>
        )}
        {label(stats) && <span className="mono">{label(stats)}</span>}
        {stats.failed > 0 && <span className="badge failed">{stats.failed} failed</span>}
      </button>
      {open && (
        <div id={popId} className="popover" role="dialog" aria-labelledby={`${popId}-t`}>
          <h2 id={`${popId}-t`}>Jobs{project ? ` · ${project.name}` : ""}</h2>
          {jobs.length === 0 && <p className="muted">Nothing is running. Jobs show up here when you add footage.</p>}
          {groups.running.length > 0 && (
            <section className="job-group">
              <h3>Running</h3>
              <ul className="plain">{groups.running.map((j) => row(j, "cancel"))}</ul>
            </section>
          )}
          {groups.queued.length > 0 && (
            <section className="job-group">
              <h3>Queued ({groups.queued.length})</h3>
              <ul className="plain">{groups.queued.map((j) => row(j, "cancel"))}</ul>
            </section>
          )}
          {groups.failed.length > 0 && (
            <section className="job-group">
              <h3>Failed</h3>
              <ul className="plain">{groups.failed.map((j) => row(j, "retry"))}</ul>
            </section>
          )}
          {groups.doneCount > 0 && (
            <details className="job-group">
              <summary>Done ({groups.doneCount})</summary>
              <ul className="plain">{groups.done.map((j) => row(j, null))}</ul>
            </details>
          )}
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
        </div>
      )}
    </>
  );
}

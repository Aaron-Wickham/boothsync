import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Link, useLocation } from "react-router-dom";
import { api } from "../api/client";
import type { Job, Project } from "../api/types";
import JobProgress, { ProgressBar } from "../components/JobProgress";
import { describeError } from "../lib/errors";
import { jobTitle, type JobStats } from "../lib/jobs";
import { Popover } from "../ui/Popover";

interface Props {
  stats: JobStats;
  project: Project | null;
  open: boolean;
  onToggle: () => void;
  /** Esc, a click outside or a route change closed the popover */
  onClose: () => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onJobChanged: (job: Job) => void;
  readOnly: boolean;
}

function label(stats: JobStats): string {
  if (stats.active > 0) {
    const eta = stats.etaMin != null ? ` · ~${stats.etaMin} min` : "";
    return `${stats.active} ${stats.active === 1 ? "job" : "jobs"} · ${stats.pct}%${eta}`;
  }
  return stats.failed > 0 || stats.cancelled > 0 ? "" : "No jobs";
}

export default function JobsButton({ stats, project, open, onToggle, onClose, buttonRef, onJobChanged, readOnly }: Props) {
  const popId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(null);
  const { groups } = stats;
  /** Nothing to list: jobs of removed recordings and cameras are already filtered out of the groups. */
  const empty = !groups.running.length && !groups.queued.length && !groups.failed.length && !groups.cancelled.length && !groups.doneCount;
  const title = `Jobs${project ? ` · ${project.name}` : ""}`;
  const onImport = useLocation().pathname.endsWith("/import");

  // Keyboard users opening with ⇧J land inside the popover; Esc (the Popover) returns focus to the button.
  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  async function act(fn: () => Promise<Job>) {
    setError(null);
    try {
      onJobChanged(await fn());
    } catch (e) {
      setError(describeError(e, "That didn't work. Try again."));
    }
  }

  const retryButton = (j: Job, title: string) => (
    <button className="btn ghost" disabled={readOnly} aria-label={`Try again ${title}`} onClick={() => act(() => api.retryJob(j.id))}>
      Try again
    </button>
  );

  const row = (j: Job) => {
    const title = jobTitle(j, project);
    const live = j.status === "running" || j.status === "queued";
    const eta = stats.jobEta[j.id];
    return (
      <li key={j.id} className="job-row">
        <span className="job-title">{title}</span>
        {(live || j.status === "failed") && (
          <div className="job-line">
            <JobProgress job={j} label={title} />
            {live && (
              <span className="mono muted">
                {Math.round(j.progress * 100)}%{eta != null && <span className="job-eta"> ~{eta} min</span>}
              </span>
            )}
            {live && (
              <button className="btn ghost" disabled={readOnly} aria-label={`Cancel ${title}`} onClick={() => act(() => api.cancelJob(j.id))}>
                Cancel
              </button>
            )}
            {j.status === "failed" && retryButton(j, title)}
          </div>
        )}
        {j.status === "cancelled" && (
          <div className="job-line">
            <span className="progress-msg grow">Cancelled.</span>
            {retryButton(j, title)}
          </div>
        )}
      </li>
    );
  };

  const group = (title: string, list: Job[]) =>
    list.length > 0 && (
      <section className="job-group">
        <h3>{title}</h3>
        <ul className="plain">{list.map(row)}</ul>
      </section>
    );

  return (
    <>
      <button
        ref={buttonRef}
        className={stats.active === 0 && stats.failed === 0 && stats.cancelled === 0 ? "btn ghost jobs-btn idle" : "btn jobs-btn"}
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
        {label(stats) && <span className={stats.active > 0 ? "mono" : undefined}>{label(stats)}</span>}
        {stats.failed > 0 && <span className="badge failed">{stats.failed} failed</span>}
        {stats.cancelled > 0 && <span className="badge offline">{stats.cancelled} cancelled</span>}
      </button>
      <Popover id={popId} anchorRef={buttonRef} open={open} onClose={onClose} label={title}>
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {empty && (
          <p className="muted">
            Nothing is running. Jobs show up here when you add footage
            {project && !onImport ? (
              <>
                {" on Import. "}
                <Link to={`/p/${project.id}/import`}>Go to Import</Link>
              </>
            ) : (
              "."
            )}
          </p>
        )}
        {group("Running", groups.running)}
        {group(`Queued (${groups.queued.length})`, groups.queued)}
        {group("Failed", groups.failed)}
        {group(`Cancelled (${groups.cancelled.length})`, groups.cancelled)}
        {groups.doneCount > 0 && (
          <details className="job-group">
            <summary>Done ({groups.doneCount})</summary>
            <ul className="plain">{groups.done.map(row)}</ul>
          </details>
        )}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </Popover>
    </>
  );
}

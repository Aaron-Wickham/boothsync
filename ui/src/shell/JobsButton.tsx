import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Job, Project } from "../api/types";
import JobProgress, { ProgressBar } from "../components/JobProgress";
import { describeError } from "../lib/errors";
import { dismissJob, jobTitle, type JobStats } from "../lib/jobs";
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
    // "GOPRO 1 · proxy": the camera first, the job's kind after; the full title (with the file) on hover
    const [kind, cam] = title.split(" · ");
    const short = cam ? `${cam} · ${kind.toLowerCase()}` : kind;
    const live = j.status === "running" || j.status === "queued";
    const eta = stats.jobEta[j.id];
    const pct = Math.round(Math.min(1, Math.max(0, j.progress)) * 100);
    return (
      <li key={j.id} className="job-row">
        <div className="job-line">
          <span className="job-title" title={title}>
            {short}
          </span>
          {live && (
            <>
              <ProgressBar pct={j.status === "queued" ? 0 : pct} label={title} />
              <span className="mono muted job-amount">
                {j.status === "queued" ? (
                  "waiting"
                ) : (
                  <>
                    {pct}%{eta != null && <span className="job-eta"> · {eta} min</span>}
                  </>
                )}
              </span>
              <button className="btn ghost inline-btn" disabled={readOnly} aria-label={`Cancel ${title}`} onClick={() => act(() => api.cancelJob(j.id))}>
                Cancel
              </button>
            </>
          )}
          {(j.status === "failed" || j.status === "cancelled") && (
            <>
              {retryButton(j, title)}
              {/* clears it from the list and the top bar's "1 failed" (kept on this Mac only) */}
              <button className="btn ghost inline-btn" aria-label={`Dismiss ${title}`} title="Dismiss" onClick={() => dismissJob(j.id)}>
                Dismiss
              </button>
            </>
          )}
        </div>
        {j.status === "failed" && <JobProgress job={j} label={title} />}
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
        {/* one line always: the count and percent stay, the time left drops first on a narrow window (fix-panels.css) */}
        {label(stats) &&
          (stats.active > 0 ? (
            <span className="mono jobs-label">
              {`${stats.active} ${stats.active === 1 ? "job" : "jobs"} · ${stats.pct}%`}
              {stats.etaMin != null && (
                <>
                  {" "}
                  <span className="jobs-eta">{`· ~${stats.etaMin} min`}</span>
                </>
              )}
            </span>
          ) : (
            <span className="jobs-label">{label(stats)}</span>
          ))}
        {stats.failed > 0 && <span className="badge failed">{stats.failed} failed</span>}
        {stats.cancelled > 0 && <span className="badge offline">{stats.cancelled} cancelled</span>}
      </button>
      <Popover id={popId} anchorRef={buttonRef} open={open} onClose={onClose} label={title}>
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {empty && <p className="muted">Nothing running</p>}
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

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, ApiError } from "../api/client";
import type { Job, Project } from "../api/types";
import ErrorDetails from "../components/ErrorDetails";
import { ProgressBar } from "../components/JobProgress";
import { describeError, jobErrorReason } from "../lib/errors";
import { dismissJob, jobShort, jobTitle, runAgain, runningPct, type JobStats } from "../lib/jobs";
import { leftText, minutesText } from "../lib/timeLeft";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Panel";
import { Popover } from "../ui/Popover";
import type { Exports } from "../lib/useExports";
import { ExportsList } from "./ExportsList";

interface Props {
  /** the videos in line, from every project */
  exports: Exports;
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

function label(stats: JobStats, exports: Exports): ReactNode {
  if (stats.active > 0) {
    return <>{`${stats.active} ${stats.active === 1 ? "job" : "jobs"} `}<span className="jobs-pct">{`· ${stats.pct}%`}</span></>;
  }
  const waiting = exports.items.filter((i) => i.status === "waiting").length;
  if (waiting) return waiting === 1 ? "1 export waits" : `${waiting} exports wait`;
  if (stats.failed > 0 || stats.cancelled > 0) return "";
  return stats.groups.doneCount > 0 || exports.items.some((i) => i.status === "done") ? "Jobs done" : "No jobs";
}

export default function JobsButton({ stats: all, exports, project, open, onToggle, onClose, buttonRef, onJobChanged, readOnly }: Props) {
  const popId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string | null>(null);
  // another project's failed export is listed, but this project isn't the one that failed
  const failedExports = exports.items.filter((i) => i.status === "failed" && (!project || i.project_id === project.id)).length;
  const stats = failedExports ? { ...all, failed: all.failed + failedExports } : all;
  // an export is listed under Exports, not again among the jobs
  const groups = { ...stats.groups, running: stats.groups.running.filter((j) => !j.export), queued: stats.groups.queued.filter((j) => !j.export) };
  const busy = stats.active > 0;
  /** Nothing to list: jobs of removed recordings and cameras are already filtered out of the groups. */
  const empty = !exports.items.length && !groups.running.length && !groups.queued.length && !groups.failed.length && !groups.cancelled.length && !groups.doneCount;
  const title = `Jobs${project ? ` · ${project.name}` : ""}`;

  // Keyboard users opening with ⇧J land inside the popover; Esc (the Popover) returns focus to the button.
  useEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);

  function actOnExports(change: () => Promise<void>) {
    setError(null);
    change().catch((e: unknown) => setError(e instanceof ApiError && (e.code === "copy_gone" || e.code === "not_found" || e.code === "line_changed") && e.detail ? e.detail : describeError(e, "That didn't work. Try again.")));
  }

  async function act(fn: () => Promise<Job[]>) {
    setError(null);
    try {
      (await fn()).forEach(onJobChanged);
    } catch (e) {
      setError(describeError(e, "That didn't work. Try again."));
    }
  }

  const retryButton = (j: Job, title: string) => (
    <Button variant="ghost" size="sm" disabled={readOnly} aria-label={`Try again ${title}`} onClick={() => act(() => runAgain(j))}>
      Try again
    </Button>
  );

  const row = (j: Job) => {
    const title = jobTitle(j, project);
    // "GOPRO 1 · proxy": the camera first, the job's kind after; the full title (with the file) on hover
    const short = jobShort(j, project);
    const live = j.status === "running" || j.status === "queued";
    const eta = stats.jobEta[j.id];
    const pct = runningPct(j.progress);
    return (
      <li key={j.id} className="job-row">
        <div className={live ? "job-line live" : "job-line"}>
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
                    {pct}%{eta != null && <span className="job-eta"> · {minutesText(eta)} left</span>}
                  </>
                )}
              </span>
              <Button variant="ghost" size="sm" disabled={readOnly} aria-label={`Cancel ${title}`} onClick={() => act(async () => [await api.cancelJob(j.id)])}>
                Cancel
              </Button>
            </>
          )}
          {(j.status === "failed" || j.status === "cancelled") && (
            <>
              {j.retryable && retryButton(j, title)}
              {/* clears it from the list and the top bar's "1 failed" (kept on this Mac only) */}
              <Button variant="ghost" size="sm" aria-label={`Dismiss ${title}`} title="Dismiss" onClick={() => dismissJob(j.id)}>
                Dismiss
              </Button>
            </>
          )}
        </div>
        {(j.status === "failed" || j.error_code) && (
          <>
            <p className="job-why">{jobErrorReason(j)}</p>
            {j.error && <ErrorDetails raw={j.error} />}
          </>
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
        {/* one line always: how many and how far; the time left is in the list */}
        {label(stats, exports) && <span className={busy ? "t-data jobs-label" : "jobs-label"}>{label(stats, exports)}</span>}
        {stats.failed > 0 && <Badge tone="failed">{`${stats.failed} failed`}</Badge>}
        {stats.cancelled > 0 && <Badge tone="offline">{`${stats.cancelled} canceled`}</Badge>}
      </button>
      <Popover id={popId} anchorRef={buttonRef} open={open} onClose={onClose} label={title}>
        <h2 ref={heading} tabIndex={-1}>
          {title}
        </h2>
        {empty && <p className="muted">Nothing running</p>}
        {stats.active > 1 && stats.etaMin !== null && <p className="t-label jobs-left">{leftText(stats.etaMin)}</p>}
        <ExportsList exports={exports} eta={stats.jobEta} act={actOnExports} readOnly={readOnly} />
        {group("Running", groups.running)}
        {group(`Queued (${groups.queued.length})`, groups.queued)}
        {group("Failed", groups.failed)}
        {group(`Canceled (${groups.cancelled.length})`, groups.cancelled)}
        {groups.doneCount > 0 && (
          <div className="job-group">
            <Disclosure title={`Done (${groups.doneCount})`}>
              <ul className="plain">{groups.done.map(row)}</ul>
            </Disclosure>
          </div>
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

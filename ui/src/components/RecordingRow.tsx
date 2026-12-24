import { useState } from "react";
import { api } from "../api/client";
import type { ColorProfile, Job, Project, Recording } from "../api/types";
import { openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { describeError, jobErrorReason, plainJobError } from "../lib/errors";
import { latestJob } from "../lib/jobs";
import { baseName, recordingWarnings, specLine, specShort, type WarningEnv } from "../lib/mediaWarnings";
import { audioWarningLine } from "../lib/exportExtras";
import { importStatusLabel, statusDot } from "../lib/status";
import RecSuffix from "./RecSuffix";
import JobProgress from "./JobProgress";
import ConfirmDialog from "./ConfirmDialog";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Segmented } from "../ui/Segmented";
import { Icon } from "../ui/Icon";
import { StatusDot } from "../ui/StatusDot";

interface Props {
  rec: Recording;
  project: Project;
  jobs: Job[];
  jobEta: Record<string, number>;
  env?: WarningEnv;
  readOnly: boolean;
  checkingLut: boolean;
  onChanged: () => Promise<unknown>;
  upsertJob: (job: Job) => void;
  onCheckLut: () => void;
  /** The recording is gone: put focus somewhere that still exists (its camera's actions button). */
  onRemoved?: () => void;
}

const PREFIX = { error: "Error: ", warn: "Warning: ", info: "Note: " } as const;
const DOT = { error: "failed", warn: "review", info: "offline" } as const;
const COLOR_CHOICES: Array<{ label: string; profile: ColorProfile | null }> = [
  { label: "GP-Log", profile: "gp_log" },
  { label: "Normal colour", profile: "standard" },
  { label: "Let BoothSync decide", profile: null },
];

export default function RecordingRow({ rec, project, jobs, jobEta, env, readOnly, checkingLut, onChanged, upsertJob, onCheckLut, onRemoved }: Props) {
  const [colorBusy, setColorBusy] = useState(false);
  const [colorError, setColorError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  /** Set after a colour choice: the proxy is being rebuilt, whatever the job list says until a newer job shows up. */
  const [requeuedAfter, setRequeuedAfter] = useState<{ jobId: string | null } | null>(null);
  const name = baseName(rec.files[0] ?? rec.id);
  const camera = project.cameras.find((c) => c.recordings.some((r) => r.id === rec.id));
  const label = camera ? recordingLabel(rec, camera, project) : { name: name.replace(/\.[^.]+$/, ""), suffix: null };
  const stem = stemText(label);
  /** The file name as the row shows it, without its extension: "GX010044". */
  const shortName = name.replace(/\.[^.]+$/, "");
  const warnings = recordingWarnings(rec, project, env);

  async function setColor(profile: ColorProfile | null) {
    setColorBusy(true);
    setColorError(null);
    try {
      await api.setColor(project.id, rec.id, profile);
      setRequeuedAfter({ jobId: latestJob(jobs, "proxy", rec.id)?.id ?? null });
      await onChanged();
    } catch (e) {
      setColorError(`Couldn't save the colour profile. ${describeError(e, "")}`.trim());
    } finally {
      setColorBusy(false);
    }
  }

  async function retry(...failedJobs: Job[]) {
    setRetryError(null);
    try {
      for (const job of failedJobs) upsertJob(await api.retryJob(job.id));
    } catch (e) {
      setRetryError(describeError(e, "Couldn't start it again. Try again."));
    }
  }

  async function remove() {
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await api.deleteRecording(project.id, rec.id);
    } catch (e) {
      setRemoveError(describeError(e, "Couldn't remove the recording. Try again.", { plainOnly: true }));
      setRemoveBusy(false);
      return;
    }
    // removed: the dialog's work is done even if the refetch below fails
    setRemoving(false);
    setRemoveBusy(false);
    try {
      await onChanged();
    } catch {
      /* the jobs stream and the next refetch catch up */
    }
    onRemoved?.();
  }

  /** A failed job's cell: what failed and Try again. Why it failed is a full-width line under the row. */
  const failure = (job: Job, badge: string, note?: string) => (
    <>
      <span className="rec-status"><StatusDot kind="failed" /> {badge}</span>
      <button
        type="button"
        className="btn ghost"
        disabled={readOnly}
        aria-label={`Try again: ${job.kind === "sync" ? "sync" : "preview"} for ${stem}`}
        onClick={() => void retry(job)}
      >
        Try again
      </button>
      {note && <span className="muted clamp">{note}</span>}
    </>
  );

  const pj = latestJob(jobs, "proxy", rec.id);
  const sj = latestJob(jobs, "sync", rec.id);
  const failedJobs = [pj, sj].filter((j): j is Job => j?.status === "failed");
  const rebuilding = requeuedAfter !== null && (pj?.id ?? null) === requeuedAfter.jobId;
  let proxy;
  if (pj?.status === "running") {
    const eta = jobEta[pj.id];
    proxy = (
      <>
        <div className="grow">
          <JobProgress job={{ ...pj, message: "" }} label={`Preview for ${stem}`} />
        </div>
        <span className="t-data">
          {Math.round(pj.progress * 100)}%{eta != null ? ` · ~${eta} min` : ""}
        </span>
      </>
    );
  } else if (pj?.status === "queued" || rebuilding) proxy = <span className="muted">Preview queued</span>;
  else if (pj?.status === "failed") proxy = failure(pj, "Preview failed", rec.proxy_path ? "Showing the previous one" : undefined);
  else if (rec.proxy_path) proxy = <span className="muted">Preview ready</span>;
  else proxy = <span className="muted">No preview yet</span>;

  const res = project.sync[rec.id];
  let syncCell;
  // while the proxy is made, the bar is the one status: no "Not synced" badge beside it
  const proxyPending = !rec.proxy_path && (pj?.status === "running" || pj?.status === "queued" || rebuilding);
  if (!project.master_audio) syncCell = <span className="muted">Waits for master audio</span>;
  else if (proxyPending && (project.sync[rec.id]?.status ?? "pending") === "pending" && sj?.status !== "running" && sj?.status !== "failed") syncCell = null;
  else {
    const shown = res?.status ?? "pending";
    const failed = sj?.status === "failed";
    const warn = openWarn(res);
    const showConfidence = res && (res.status === "ok" || res.status === "needs_review");
    syncCell = (
      <>
        {sj?.status === "running" && <span className="rec-status"><StatusDot kind="running" /> Syncing…</span>}
        {failed && failure(sj, "Sync failed")}
        {/* a failed proxy: the recording is skipped, as the Ready strip counts it */}
        {!failed && shown === "pending" && failedJobs.length > 0 ? (
          <span className="muted">Skipped</span>
        ) : (
          !(failed && shown === "pending") && <span className="rec-status"><StatusDot kind={statusDot(shown)} /> {importStatusLabel(shown)}</span>
        )}
        {placedByClock(res) && (
          <span className="muted rec-clock" role="img" aria-label="Note: placed using camera clock" title="Placed using the camera's clock">
            <Icon name="info" />
          </span>
        )}
        {warn && (
          <span className="muted reason-line" title={warn.detail || undefined}>
            {reasonText(warn, project)}
          </span>
        )}
        {showConfidence && (
          <>
            <span className="muted" title="Sync confidence" aria-hidden="true">
              {Math.round(res.confidence * 100)}% sure
            </span>
            <span className="sr-only">confidence {Math.round(res.confidence * 100)} percent</span>
          </>
        )}
      </>
    );
  }

  const failureLines = failedJobs.map((j) => ({ job: j, text: plainJobError(j.kind === "sync" ? "sync" : "proxy", j.error, camera?.label) }));
  const rowItems: MenuItem[] = [
    ...(failedJobs.length > 0 ? [{ label: "Try again", onSelect: () => void retry(...failedJobs) }] : []),
    { label: "Remove recording…", danger: true, onSelect: () => setRemoving(true) },
  ];

  return (
    <li className={rec.offline ? "offline" : undefined}>
      <div className="rec-line">
        <div className="rec-id">
          <span className="rec-name" title={rec.files[0]}>
            {name}
          </span>
          <RecSuffix suffix={label.suffix} />
          {rec.files.length > 1 && (
            <span className="muted">
              +{rec.files.length - 1} {rec.files.length === 2 ? "chapter" : "chapters"}
            </span>
          )}
          {rec.offline && <span className="badge offline">Offline</span>}
        </div>
        <div className="rec-cell proxy">{proxy}</div>
        <div className="rec-cell syncc">{syncCell}</div>
        <MenuButton label={`Actions for ${shortName}`} trigger="⋯" triggerClass="btn ghost" disabled={readOnly} items={rowItems} singleIcon="delete" singleLabel={`Remove ${shortName}…`} />
      </div>
      <div className="t-caption rec-spec" title={specLine(rec)}>
        {specShort(rec)}
        <span className="sr-only">{` · ${specLine(rec)}`}</span>
      </div>
      {warnings.length + failureLines.length > 0 && (
        <ul className="warnings" aria-label={`Warnings for ${stem}`}>
          {failureLines.map(({ job, text }) => (
            <li key={job.id}>
              <StatusDot kind="failed" />
              <span className="sr-only">{PREFIX.error}</span>
              <span>{text}</span>
              <details className="reason-why warn-more">
                <summary>Details</summary>
                <p>{jobErrorReason(job.error)}</p>
                {job.error && <pre className="mono">{job.error}</pre>}
              </details>
            </li>
          ))}
          {warnings.map((w, i) => (
            <li key={i}>
              <StatusDot kind={DOT[w.level]} />
              <span className="sr-only">{PREFIX[w.level]}</span>
              {audioWarningLine(w.text) === w.text ? (
                <span>{w.text}</span>
              ) : (
                // a camera sound warning (clipped, silent) in one short line; the engine's words in its title and for screen readers
                <span title={w.text}>
                  <span aria-hidden="true">{audioWarningLine(w.text)}</span>
                  <span className="sr-only">{w.text}</span>
                </span>
              )}
              {w.action === "check-lut" && (
                <button type="button" className="btn ghost" disabled={checkingLut} onClick={onCheckLut}>
                  {checkingLut ? "Checking…" : "Check again"}
                </button>
              )}
              {w.action === "confirm-color" && (
                <>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor("gp_log")}>
                    Yes, it's GP-Log
                  </button>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor("standard")}>
                    No, normal colour
                  </button>
                  <span className="muted warn-more">Your answer makes this preview again (a few minutes).</span>
                </>
              )}
              {w.action === "change-color" && (
                <Segmented
                  label={`Colour profile for ${stem}`}
                  size="sm"
                  disabled={readOnly || colorBusy}
                  options={COLOR_CHOICES.map((c) => ({ value: c.profile, label: c.label }))}
                  value={rec.color_override}
                  onChange={(v) => void setColor(v)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {retryError && (
        <p className="field-error" role="alert">
          {retryError}
        </p>
      )}
      {colorError && (
        <p className="field-error" role="alert">
          {colorError}
        </p>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${shortName}${camera ? ` from ${camera.label}` : ""}?`}
          confirmLabel="Remove recording"
          busyLabel="Removing…"
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void remove()}
          onCancel={() => {
            setRemoving(false);
            setRemoveError(null);
          }}
        >
          BoothSync forgets this recording and stops its jobs. The file on disk is not touched, so you can add it again later.
        </ConfirmDialog>
      )}
    </li>
  );
}

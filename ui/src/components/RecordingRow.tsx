import { useState } from "react";
import { api } from "../api/client";
import type { ColorProfile, Job, MediaInfo, Project, Recording } from "../api/types";
import { openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { describeError, jobErrorReason, plainJobError } from "../lib/errors";
import { latestJob } from "../lib/jobs";
import { baseName, colourText, fpsLabel, isUrgent, lengthLabel, recordingWarnings, soundText } from "../lib/mediaWarnings";
import { audioWarningLine } from "../lib/exportExtras";
import { statusLabel } from "../lib/status";
import JobProgress from "./JobProgress";
import ConfirmDialog from "./ConfirmDialog";
import { Button } from "../ui/Button";
import { Row } from "../ui/Row";
import { Icon } from "../ui/Icon";
import { StatusDot } from "../ui/StatusDot";

interface Props {
  rec: Recording;
  project: Project;
  jobs: Job[];
  jobEta: Record<string, number>;
  readOnly: boolean;
  onChanged: () => Promise<unknown>;
  upsertJob: (job: Job) => void;
  /** The camera's Details are open: every fact. Closed, only what needs the DJ shows. */
  open: boolean;
  /** The recording is gone: put focus somewhere that still exists (its camera's actions button). */
  onRemoved?: () => void;
}

const PREFIX = { error: "Error: ", warn: "Warning: ", info: "Note: " } as const;
const DOT = { error: "failed", warn: "review", info: "offline" } as const;

/** A sound file's own facts: what the recorder wrote. */
function SoundFacts({ m, rec }: { m: MediaInfo; rec: Recording }) {
  const rate = m.audio_sample_rate;
  const gain = Math.round(rec.audio_gain_db ?? 0);
  return (
    <>
      <Row aligned label="Channels">
        <span className="t-label">{soundText(m)}</span>
      </Row>
      <Row aligned label="Sample rate">
        <span className="t-label">{rate ? `${Number((rate / 1000).toFixed(1))} kHz` : "Not known"}</span>
      </Row>
      <Row aligned label="Bit depth">
        <span className="t-label">{m.bit_depth ? `${m.bit_depth}-bit${m.audio_float ? " float" : ""}` : "Not known"}</span>
      </Row>
      {gain !== 0 && (
        <Row aligned label="Level">
          <span className="t-label">{`Turned ${gain > 0 ? "up" : "down"} ${Math.abs(gain)} dB`}</span>
        </Row>
      )}
    </>
  );
}

export default function RecordingRow({ rec, project, jobs, jobEta, readOnly, onChanged, upsertJob, open, onRemoved }: Props) {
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
  const room = camera ? null : (project.room_sounds?.find((x) => x.recordings.some((r) => r.id === rec.id)) ?? null);
  const owner = camera ?? room;
  const label = camera ? recordingLabel(rec, camera, project) : { name: name.replace(/\.[^.]+$/, ""), suffix: null };
  const stem = stemText(label);
  /** The file name as the row shows it, without its extension: "GX010044". */
  const shortName = name.replace(/\.[^.]+$/, "");
  const warnings = recordingWarnings(rec, project).filter((w) => open || isUrgent(w));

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

  const pj = latestJob(jobs, "proxy", rec.id);
  const sj = latestJob(jobs, "sync", rec.id);
  const failedJobs = [pj, sj].filter((j): j is Job => j?.status === "failed");
  const rebuilding = requeuedAfter !== null && (pj?.id ?? null) === requeuedAfter.jobId;
  // the preview's own row, only while there is something to say about it
  let preview;
  if (pj?.status === "running") {
    const eta = jobEta[pj.id];
    preview = (
      <>
        <span className="grow">
          <JobProgress job={{ ...pj, message: "" }} label={`Preview for ${stem}`} />
        </span>
        <span className="t-data">{`${Math.round(pj.progress * 100)}%${eta != null ? `, about ${eta} min left` : ""}`}</span>
      </>
    );
  } else if (room && pj?.status === "failed") preview = null; // its own line says so
  else if (pj?.status === "queued" || rebuilding) preview = "Waiting its turn";
  else if (pj?.status === "failed") preview = rec.proxy_path ? "Showing the previous one" : "Failed";
  else if (!rec.proxy_path) preview = "Not made yet";

  const res = project.sync[rec.id];
  const warn = openWarn(res);
  const syncText = !project.master_audio
    ? "Waits for the music"
    : sj?.status === "running"
      ? "Syncing"
      : sj?.status === "failed"
        ? "Failed"
        : (res?.status === "ok" || res?.status === "needs_review")
          ? `${Math.round(res.confidence * 100)}% sure`
          : statusLabel(res?.status ?? "pending");
  const failureLines = failedJobs.map((j) => ({ job: j, text: room && j.kind !== "sync" ? `Couldn't read ${room.label}.` : plainJobError(j.kind === "sync" ? "sync" : "proxy", j.error, owner?.label) }));
  const m = rec.media[0];
  const several = (owner?.recordings.length ?? 0) > 1;
  if (!open && warnings.length + failureLines.length === 0 && !retryError && !colorError) return null;

  return (
    <li className={rec.offline ? "offline" : undefined}>
      {open && several && (
        <div className="rec-head">
          <h3 className="t-heading" title={rec.files[0]}>
            {`Part ${(owner?.recordings.findIndex((r) => r.id === rec.id) ?? 0) + 1}`}
          </h3>
          {label.suffix && <span className="t-label muted">{label.suffix}</span>}
          <span className="t-data muted">{lengthLabel(rec.duration_s)}</span>
        </div>
      )}
      {open && (
        <div className="rec-facts">
          <Row aligned label={rec.files.length === 1 ? "File" : "Files"} className="top">
            <span className="rec-files t-label">
              {rec.files.map((f) => (
                <span key={f} title={f}>
                  {baseName(f)}
                </span>
              ))}
              {rec.files.length > 1 && <span className="muted">{`${rec.files.length} ${room ? "parts" : "chapters"}`}</span>}
            </span>
          </Row>
          {m && room && <SoundFacts m={m} rec={rec} />}
          {m && !room && (
            <>
              <Row aligned label="Picture">
                <span className="t-label">{`${m.width}×${m.height}${m.bit_depth != null ? `, ${m.bit_depth}-bit` : ""}`}</span>
              </Row>
              <Row aligned label="Frame rate">
                <span className="t-label">{m.fps ? `${fpsLabel(m.fps)} a second${m.variable_fps ? ", not steady" : ""}` : "Not known"}</span>
              </Row>
              <Row aligned label="Colour">
                <span className="t-label">{colourText(rec, m)}</span>
              </Row>
              <Row aligned label="Sound">
                <span className="t-label">{soundText(m)}</span>
              </Row>
            </>
          )}
          <Row aligned label="Sync">
            <span className="t-label">{syncText}</span>
            {placedByClock(res) && (
              <span className="muted rec-clock" role="img" aria-label="Note: placed using camera clock" title="Placed using the camera's clock">
                <Icon name="info" />
              </span>
            )}
            {warn && (
              <span className="t-label muted" title={warn.detail || undefined}>
                {reasonText(warn, project)}
              </span>
            )}
          </Row>
          {preview != null && (
            <Row aligned label={room ? "Getting ready" : "Preview"}>
              {typeof preview === "string" ? <span className="t-label">{preview}</span> : preview}
            </Row>
          )}
        </div>
      )}
      {warnings.length + failureLines.length > 0 && (
        <ul className="warnings" aria-label={`Warnings for ${stem}`}>
          {failureLines.map(({ job, text }) => (
            <li key={job.id}>
              <StatusDot kind="failed" />
              <span className="sr-only">{PREFIX.error}</span>
              <span>{text}</span>
              <button type="button" className="btn" disabled={readOnly} aria-label={`Try again: ${job.kind === "sync" ? "sync" : "preview"} for ${stem}`} onClick={() => void retry(job)}>
                Try again
              </button>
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
              {w.action === "confirm-color" && (
                <>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor(m?.color_profile ?? "log")}>
                    Yes, it's log
                  </button>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor("standard")}>
                    No, normal colour
                  </button>
                  <span className="muted warn-more">Your answer makes this preview again (a few minutes).</span>
                </>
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
      {open && (
        <Button variant="ghost" className="rec-remove" disabled={readOnly} aria-label={`Remove ${shortName}…`} onClick={() => setRemoving(true)}>
          <Icon name="delete" />
          {several ? "Remove this recording" : "Remove recording"}
        </Button>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${shortName}${owner ? ` from ${owner.label}` : ""}?`}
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

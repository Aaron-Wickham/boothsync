import { useState } from "react";
import { api } from "../api/client";
import type { ColorProfile, Job, Project, Recording } from "../api/types";
import { describeError } from "../lib/errors";
import { latestJob } from "../lib/jobs";
import { baseName, fileStem, recordingWarnings, specLine, type WarningEnv } from "../lib/mediaWarnings";
import { statusClass, statusLabel } from "../lib/status";
import JobProgress from "./JobProgress";

interface Props {
  rec: Recording;
  project: Project;
  jobs: Job[];
  jobEta: Record<string, number>;
  env?: WarningEnv;
  readOnly: boolean;
  checkingLut: boolean;
  onChanged: () => Promise<unknown>;
  onCheckLut: () => void;
}

const PREFIX = { error: "Error: ", warn: "Warning: ", info: "Note: " } as const;
const GLYPH = { error: "✕", warn: "▲", info: "ⓘ" } as const;
const firstLine = (s: string) => s.split("\n")[0].trim();

export default function RecordingRow({ rec, project, jobs, jobEta, env, readOnly, checkingLut, onChanged, onCheckLut }: Props) {
  const [colorBusy, setColorBusy] = useState(false);
  const [colorError, setColorError] = useState<string | null>(null);
  const name = baseName(rec.files[0] ?? rec.id);
  const stem = fileStem(rec.files[0] ?? rec.id);
  const warnings = recordingWarnings(rec, project, env);

  async function setColor(profile: ColorProfile) {
    setColorBusy(true);
    setColorError(null);
    try {
      await api.setColor(project.id, rec.id, profile);
      await onChanged();
    } catch (e) {
      setColorError(`Couldn't save the colour profile. ${describeError(e, "")}`.trim());
    } finally {
      setColorBusy(false);
    }
  }

  const pj = latestJob(jobs, "proxy", rec.id);
  let proxy;
  if (pj?.status === "running") {
    const eta = jobEta[pj.id];
    proxy = (
      <>
        <div className="grow">
          <JobProgress job={{ ...pj, message: "" }} label={`Proxy for ${stem}`} />
        </div>
        <span className="mono">
          {Math.round(pj.progress * 100)}%{eta != null ? ` ~${eta} min` : ""}
        </span>
      </>
    );
  } else if (pj?.status === "queued") proxy = <span className="muted">Proxy queued</span>;
  else if (pj?.status === "failed" && !rec.proxy_path)
    proxy = (
      <>
        <span className="badge failed">Failed</span>
        <span className="field-error">{firstLine(pj.error ?? "Proxy failed")}</span>
      </>
    );
  else if (rec.proxy_path) proxy = <span className="muted">Proxy ready</span>;
  else proxy = <span className="muted">No proxy yet</span>;

  const res = project.sync[rec.id];
  const sj = latestJob(jobs, "sync", rec.id);
  let syncCell;
  if (!project.master_audio) syncCell = <span className="muted">Waits for master audio</span>;
  else {
    const shown = res?.status ?? (rec.offline ? "offline" : "pending");
    syncCell = (
      <>
        {sj?.status === "running" && <span className="badge running">Running</span>}
        {sj?.status === "failed" && (
          <>
            <span className="badge failed">Failed</span>
            <span className="field-error">{firstLine(sj.error ?? "Sync failed")}</span>
          </>
        )}
        <span className={`badge ${statusClass(shown)}`}>{statusLabel(shown)}</span>
        {res && res.status !== "pending" && (
          <>
            <span className="mono" aria-hidden="true">
              {Math.round(res.confidence * 100)}%
            </span>
            <span className="sr-only">confidence {Math.round(res.confidence * 100)} percent</span>
          </>
        )}
      </>
    );
  }

  return (
    <li className={rec.offline ? "offline" : undefined}>
      <div className="rec-line">
        <div className="rec-id">
          <span className="mono rec-name" title={rec.files[0]}>
            {name}
          </span>
          {rec.files.length > 1 && (
            <span className="muted">
              +{rec.files.length - 1} {rec.files.length === 2 ? "chapter" : "chapters"}
            </span>
          )}
          {rec.offline && <span className="badge offline">Offline</span>}
        </div>
        <div className="rec-cell proxy">{proxy}</div>
        <div className="rec-cell syncc">{syncCell}</div>
      </div>
      <div className="mono rec-spec">{specLine(rec)}</div>
      {warnings.length > 0 && (
        <ul className="warnings" aria-label={`Warnings for ${stem}`}>
          {warnings.map((w, i) => (
            <li key={i}>
              <span className={`wi ${w.level}`} aria-hidden="true">
                {GLYPH[w.level]}
              </span>
              <span className="sr-only">{PREFIX[w.level]}</span>
              <span>{w.text}</span>
              {w.action === "check-lut" && (
                <button type="button" className="btn ghost" disabled={checkingLut} onClick={onCheckLut}>
                  {checkingLut ? "Checking…" : "Check again"}
                </button>
              )}
              {w.action === "confirm-color" && (
                <>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor("gp_log")}>
                    Yes, GP-Log
                  </button>
                  <button type="button" className="btn" disabled={readOnly || colorBusy} onClick={() => void setColor("standard")}>
                    No, Standard
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {colorError && (
        <p className="field-error" role="alert">
          {colorError}
        </p>
      )}
    </li>
  );
}

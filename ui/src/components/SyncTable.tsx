import type { KeyboardEvent } from "react";
import type { Camera, Fps, Job, Project, Recording, SyncResult } from "../api/types";
import { statusClass, statusLabel } from "../lib/status";
import { openWarn, placedByClock, reasonText } from "../lib/reasons";
import { recordingLabel } from "../lib/recordingLabel";
import { driftText, nudgedText, rowStatus } from "../lib/syncReview";
import { formatOffset } from "../lib/timecode";
import RecSuffix from "./RecSuffix";
import { roleLabel as presetRoleLabel } from "../lib/cameraOptions";
import { ProgressBar } from "./JobProgress";

export interface SyncRow {
  camera: Camera;
  recording: Recording;
  /** Optimistic while a nudge is queued. */
  sync: SyncResult | undefined;
  syncJob: Job | undefined;
}

interface Props {
  rows: SyncRow[];
  project: Project;
  fps: Fps;
  selected: string | null;
  onSelect: (recId: string) => void;
  /** ↵ on a row: select it and move focus into the inspector. */
  onOpen: (recId: string) => void;
}

const NONE = <span className="muted">—</span>;

/** Recordings in frozen attention-first order. A real table inside role="grid" with a roving tabindex. */
export default function SyncTable({ rows, project, fps, selected, onSelect, onOpen }: Props) {
  const focusIdx = Math.max(0, rows.findIndex((r) => r.recording.id === selected));

  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      onOpen(id);
    }
  };

  return (
    <table className="sync-table" role="grid" aria-label="Recordings">
      <thead>
        <tr>
          <th scope="col">Camera</th>
          <th scope="col">Recording</th>
          <th scope="col">Status</th>
          <th scope="col" className="num">
            Offset
          </th>
          <th scope="col" className="num">
            Drift
          </th>
          <th scope="col" className="num">
            Conf
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ camera, recording: rec, sync, syncJob }, i) => {
          const status = rowStatus(sync, syncJob);
          const stored = sync?.status;
          const fitted = stored === "ok" || stored === "needs_review";
          const role = presetRoleLabel(camera.role);
          const label = recordingLabel(rec, camera, project);
          const warn = openWarn(sync);
          const isSel = rec.id === selected;
          const active = syncJob?.status === "running" || syncJob?.status === "queued";
          return (
            <tr
              key={rec.id}
              data-rec={rec.id}
              aria-selected={isSel}
              tabIndex={i === focusIdx ? 0 : -1}
              className={`${isSel ? "selected" : ""}${rec.offline ? " offline" : ""}`}
              onClick={() => onSelect(rec.id)}
              onKeyDown={(e) => onKey(e, rec.id)}
            >
              <td>
                <span className="strong">{camera.label}</span> <span className="muted">{role}</span>
              </td>
              <td className="mono">
                {label.name}
                {label.suffix && (
                  <>
                    {" "}
                    <RecSuffix suffix={label.suffix} />
                  </>
                )}
              </td>
              <td>
                <span className="row status-cell">
                  <span className={`badge ${statusClass(status)}`}>{statusLabel(status)}</span>
                  {placedByClock(sync) && (
                    <span className="muted" role="img" aria-label="Note: placed using camera clock">
                      ⓘ
                    </span>
                  )}
                  {rec.offline && <span className="badge offline">Offline</span>}
                </span>
                {warn && !active && (
                  <div className="muted reason-line" title={warn.detail || undefined}>
                    {reasonText(warn, project)}
                  </div>
                )}
                {active && syncJob && <ProgressBar pct={syncJob.progress * 100} label={`Sync progress for ${camera.label}`} />}
              </td>
              <td className="mono num">
                {sync && (fitted || stored === "manual") ? formatOffset(sync.offset_s + sync.nudge_s) : NONE}
                {sync && (fitted || stored === "manual") && nudgedText(sync.nudge_s, fps) && <div className="muted cell-note">{nudgedText(sync.nudge_s, fps)}</div>}
              </td>
              <td className="mono num">{sync && fitted ? driftText(sync.drift_ppm, rec.duration_s, fps) : NONE}</td>
              <td className="mono num">{sync && fitted ? `${Math.round(sync.confidence * 100)}%` : NONE}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

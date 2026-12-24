import type { KeyboardEvent } from "react";
import type { Camera, Job, Project, Recording, SyncResult } from "../api/types";
import { statusDot, syncStatusLabel } from "../lib/status";
import { placedByClock } from "../lib/reasons";
import { recordingLabel } from "../lib/recordingLabel";
import { checkText, rowStatus, startsText } from "../lib/syncReview";
import RecSuffix from "./RecSuffix";
import { roleLabel as presetRoleLabel } from "../lib/cameraOptions";
import { ProgressBar } from "./JobProgress";
import { CamPicture } from "./CameraCard";
import { Badge } from "../ui/Badge";
import { Icon } from "../ui/Icon";
import { StatusDot } from "../ui/StatusDot";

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
  selected: string | null;
  onSelect: (recId: string) => void;
  /** ↵ on a row: select it and move focus into the inspector. */
  onOpen: (recId: string) => void;
}

/** Recordings in camera-then-time order (frozen while you work), as cards: picture, camera, a status dot and how it sits. A real table inside role="grid" (headers for screen readers) with a roving tabindex. */
export default function SyncTable({ rows, project, selected, onSelect, onOpen }: Props) {
  const focusIdx = Math.max(0, rows.findIndex((r) => r.recording.id === selected));
  // Check speaks only for a row that needs you ("Weak match", "No sound on this camera"); a settled row stays quiet,
  // and with nothing to say on any row the column goes
  const checks = rows.map(({ recording: rec, sync, syncJob }) => {
    const st = rowStatus(sync, syncJob);
    return st === "needs_review" || st === "manual_required" ? checkText(sync, rec, project) : "";
  });
  const showCheck = checks.some(Boolean);

  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      onOpen(id);
    }
  };

  return (
    <table className="sync-table sync-list sync-cards" role="grid" aria-label="Recordings">
      <thead className="sr-only">
        <tr>
          <th scope="col">Camera</th>
          <th scope="col">Recording</th>
          <th scope="col">Status</th>
          <th scope="col">Starts</th>
          {showCheck && <th scope="col">Check</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ camera, recording: rec, sync, syncJob }, i) => {
          const status = rowStatus(sync, syncJob);
          const stored = sync?.status;
          const placed = stored === "ok" || stored === "needs_review" || stored === "manual";
          const role = presetRoleLabel(camera.role);
          const label = recordingLabel(rec, camera, project);
          const isSel = rec.id === selected;
          const active = syncJob?.status === "running" || syncJob?.status === "queued";
          const offset = sync && placed ? sync.offset_s + sync.nudge_s : null;
          // placed from the camera's clock and not decided by hand: a neutral dot, not a confident green
          const byClock = status === "ok" && placedByClock(sync) && (sync?.decision_rev ?? 0) === 0;
          // the file only when a camera has more than one recording (which one is this?)
          const many = camera.recordings.length > 1;
          return (
            <tr
              key={rec.id}
              data-rec={rec.id}
              aria-selected={isSel}
              tabIndex={i === focusIdx ? 0 : -1}
              className={`${isSel ? "selected" : ""}${rec.offline ? " offline" : ""}`}
              title={`${camera.label} · ${label.name}${offset !== null ? ` · starts ${startsText(offset).toLowerCase()}` : ""}`}
              onClick={() => onSelect(rec.id)}
              onKeyDown={(e) => onKey(e, rec.id)}
            >
              <td className="sync-card-pic">
                <CamPicture project={project} camera={camera} />
              </td>
              <td className="sync-card-main">
                <span className="strong">{camera.label}</span>
                {many ? (
                  <span className="muted sync-card-file">
                    {" "}
                    {label.name}
                    {label.suffix && (
                      <>
                        {" "}
                        <RecSuffix suffix={label.suffix} />
                      </>
                    )}
                  </span>
                ) : (
                  <span className="sr-only">
                    {" "}
                    {label.name}
                    {label.suffix ? ` ${label.suffix}` : ""}
                  </span>
                )}
                <span className="sync-card-line">
                  <StatusDot kind={byClock ? "offline" : statusDot(status)} />
                  {(status === "ok" || status === "manual") && offset !== null ? (
                    // the dot says it is synced: the words say where it starts
                    <>
                      <span className="sr-only">{byClock ? "Placed by camera clock" : syncStatusLabel(status)} </span>
                      <span className="muted">{startsText(offset)}</span>
                    </>
                  ) : (
                    <>
                      <span className="muted">{syncStatusLabel(status)}</span>
                      {offset !== null && <span className="sr-only">{`, ${startsText(offset)}`}</span>}
                    </>
                  )}
                  <span className="sr-only">{`, ${role}`}</span>
                  {placedByClock(sync) && (
                    <span className="muted rec-clock" role="img" aria-label="Note: placed using camera clock" title="Placed using the camera clock">
                      <Icon name="info" size={14} />
                    </span>
                  )}
                  {rec.offline && <Badge tone="offline">Offline</Badge>}
                </span>
                {!active && checks[i] && <span className="muted check-cell">{checks[i]}</span>}
                {active && syncJob && <ProgressBar pct={syncJob.progress * 100} label={`Sync progress for ${camera.label}`} />}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

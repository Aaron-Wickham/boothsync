import type { KeyboardEvent } from "react";
import type { Camera, Job, Project, Recording, SyncResult } from "../api/types";
import { cameraCheck } from "../lib/syncReview";
import { ProgressBar } from "./JobProgress";
import { useLiveJob } from "./LiveJobs";
import { CamPicture } from "./CameraCard";
import RoomWave from "./RoomWave";
import { findRoom } from "../lib/roomSound";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { StatusDot } from "../ui/StatusDot";

export interface SyncRow {
  camera: Camera;
  recording: Recording;
  /** Optimistic while a nudge is queued. */
  sync: SyncResult | undefined;
  syncJob: Job | undefined;
}

interface Props {
  /** One per recording, in camera then time order; shown as one row per camera. */
  rows: SyncRow[];
  project: Project;
  selected: string | null;
  /** The recording whose guided fix was opened with "Looks off?". */
  fixing: string | null;
  onSelect: (recId: string) => void;
  /** ↵ on a row: select it and move focus to the picture's panel. */
  onOpen: (recId: string) => void;
  onLooksOff: (recId: string) => void;
}

/** A camera's recordings, together. */
export function byCamera(rows: SyncRow[]): SyncRow[][] {
  const out = new Map<string, SyncRow[]>();
  for (const r of rows) out.set(r.camera.id, [...(out.get(r.camera.id) ?? []), r]);
  return [...out.values()];
}

/** Where the camera stands, with its syncs' percent as they go. */
function CheckLine({ rows }: { rows: SyncRow[] }) {
  const live = useLiveJob();
  const check = cameraCheck(rows.map((r) => ({ ...r, syncJob: r.syncJob && live(r.syncJob) })));
  return (
    <>
      <span className="sync-row-line t-label">
        <StatusDot kind={check.dot} />
        <span>{check.text}</span>
        {rows.some((r) => r.recording.offline) && check.text !== "File missing" && <Badge tone="offline">Offline</Badge>}
      </span>
      {check.progress !== null && <ProgressBar pct={check.progress} label={`Sync progress for ${rows[0].camera.label}`} />}
    </>
  );
}

/**
 * The cameras, in Import's order: picture, name, a dot and whether it is in time. A real table inside
 * role="grid" (headers for screen readers) with a roving tabindex.
 */
export default function SyncTable({ rows, project, selected, fixing, onSelect, onOpen, onLooksOff }: Props) {
  const cams = byCamera(rows);
  const focusIdx = Math.max(0, cams.findIndex((rs) => rs.some((r) => r.recording.id === selected)));
  return (
    <table className="sync-table sync-list" role="grid" aria-label={project.room_sounds?.length ? "Cameras and room sound" : "Cameras"}>
      <thead className="sr-only">
        <tr>
          <th scope="col">Picture</th>
          <th scope="col">Camera</th>
        </tr>
      </thead>
      <tbody>
        {cams.map((rs, i) => {
          const { camera } = rs[0];
          const check = cameraCheck(rs);
          const own = rs.find((r) => r.recording.id === selected);
          const isSel = !!own;
          const id = own ? own.recording.id : check.recId;
          const settled = check.dot === "ok" || check.text === "Placed by its clock";
          const onKey = (e: KeyboardEvent<HTMLTableRowElement>) => {
            // the row's own ↵, not its button's
            if (e.target !== e.currentTarget || e.key !== "Enter" || e.shiftKey || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            onOpen(id);
          };
          return (
            <tr
              key={camera.id}
              data-rec={id}
              aria-selected={isSel}
              tabIndex={i === focusIdx ? 0 : -1}
              className={isSel ? "selected" : ""}
              onClick={() => onSelect(id)}
              onKeyDown={onKey}
            >
              <td className="sync-row-pic">
                {findRoom(project, camera.id) ? <RoomWave projectId={project.id} recordings={camera.recordings} /> : <CamPicture project={project} camera={camera} />}
              </td>
              <td className="sync-row-main">
                <span className="t-heading sync-row-name">{camera.label}</span>
                <CheckLine rows={rs} />
                {settled && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="sync-off"
                    aria-label={`${camera.label} looks off?`}
                    aria-expanded={isSel && fixing === id}
                    onClick={(e) => {
                      e.stopPropagation();
                      onLooksOff(id);
                    }}
                  >
                    Looks off?
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

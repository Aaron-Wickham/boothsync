import { memo } from "react";
import { Link } from "react-router-dom";
import { fileStem } from "../lib/syncReview";
import { statusClass, statusLabel } from "../lib/status";
import { blockGeometry, type LaneInfo, type View } from "../lib/timeline";
import { ROLES } from "./CameraCard";

export const roleLabel = (role: string) => ROLES.find(([v]) => v === role)?.[1] ?? role;

/** `H:MM:SS` with the hour always shown: for block names read aloud. */
export function hms(seconds: number): string {
  const t = Math.round(Math.abs(seconds));
  const sign = seconds < 0 && t > 0 ? "-" : "";
  return `${sign}${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** A px of slack at the track edges so a block that runs off screen still shows its border. */
const EDGE_SLACK_PX = 2;

export const LaneHead = memo(function LaneHead({ lane, selected }: { lane: LaneInfo; selected: boolean }) {
  const { camera, badge } = lane;
  return (
    <div className={`tl-head lane-head${selected ? " selected" : ""}`} data-testid={`lane-head-${camera.id}`}>
      <span className="clamp">
        <span className="strong">{camera.label}</span> <span className="muted">{roleLabel(camera.role)}</span>
      </span>
      {badge && <span className={`badge ${statusClass(badge)}`}>{statusLabel(badge)}</span>}
    </div>
  );
});

interface Props {
  lane: LaneInfo;
  projectId: string;
  view: View;
  widthPx: number;
  selected: boolean;
  /** ↵ on a block: seek to its start. */
  onSeek: (masterT: number) => void;
}

/** One camera's coverage at master-time positions; recordings without an offset are listed, not guessed. */
function Lane({ lane, projectId, view, widthPx, selected, onSeek }: Props) {
  const { camera, blocks, unsynced } = lane;
  return (
    <div className={`tl-lane${selected ? " selected" : ""}`} role="group" aria-label={`${camera.label} lane`}>
      {widthPx > 0 &&
        blocks.map((b) => {
          if (b.end < view.start || b.start > view.end) return null;
          const g = blockGeometry(b, view, widthPx);
          const left = Math.max(-EDGE_SLACK_PX, g.left);
          const width = Math.min(widthPx + EDGE_SLACK_PX, g.left + g.width) - left;
          const edge = b.status === "ok" || b.status === "manual" ? "" : ` edge-${statusClass(b.status)}`;
          return (
            <button
              key={b.recId}
              type="button"
              className={`block${edge}${b.offline ? " hatch-offline" : ""}`}
              style={{ left: `${left}px`, width: `${width}px` }}
              aria-label={`${camera.label} ${b.name}, ${hms(b.start)} to ${hms(b.end)}, ${statusLabel(b.status)}${b.offline ? ", offline" : ""}`}
              // pointer clicks seek where they land (the track handles them); ↵ seeks to the start
              onClick={(e) => e.detail === 0 && onSeek(b.start)}
            >
              {g.showName && (
                <span className="block-name">
                  {b.name}
                  {b.chapters > 1 && <span className="muted">{` +${b.chapters - 1}`}</span>}
                </span>
              )}
              {b.offline && <span className="block-off">Offline</span>}
            </button>
          );
        })}
      {unsynced.length > 0 && (
        <div className="unsynced">
          <span className="clamp">{`${unsynced.length} not synced: ${unsynced.map((r) => fileStem(r.files[0] ?? r.id)).join(", ")}`}</span>
          <Link to={`/p/${projectId}/sync?rec=${encodeURIComponent(unsynced[0].id)}`}>Set offset</Link>
        </div>
      )}
    </div>
  );
}

export default memo(Lane);

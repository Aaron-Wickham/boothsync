import { memo, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { statusClass, statusLabel } from "../lib/status";
import { formatOffset } from "../lib/timecode";
import RecSuffix from "./RecSuffix";
import { blockGeometry, MINUS, NAME_MIN_PX, SUFFIX_MIN_PX, type LaneInfo, type View } from "../lib/timeline";
import { roleLabel as presetRoleLabel } from "../lib/cameraOptions";
import CamChip from "./CamChip";

export const roleLabel = presetRoleLabel;

/** `H:MM:SS.mmm` with a true minus: block spans read aloud (DESIGN.md voice). */
export const spanTime = (seconds: number) => formatOffset(seconds).replace("-", MINUS);

/** The camera's chip: shown once an edit exists, so the lane head and the shots name a camera the same way. */
export interface CamChipInfo {
  n: number;
  color: string;
  reuse: boolean;
}

interface HeadProps {
  lane: LaneInfo;
  projectId: string;
  selected: boolean;
  chip?: CamChipInfo | null;
  /** the cameras' summary line (outside Cuts): chip, the most urgent badge as a glyph, "n not synced · Set offset" */
  compact?: boolean;
}

/**
 * Label, role and the most urgent badge; under them, recordings that can't be placed yet. They are
 * listed here, never drawn over the track, with "Set offset" only where an offset is what's missing.
 */
export const LaneHead = memo(function LaneHead({ lane, projectId, selected, chip, compact }: HeadProps) {
  const { camera, badge, unsynced, unsyncedStatus, note } = lane;
  if (compact) {
    const manual = unsynced.find((r) => unsyncedStatus[r.id] === "manual_required");
    const manualName = manual ? stemText(recordingLabel(manual, camera)) : "";
    return (
      <div className={`tl-head lane-head compact${selected ? " selected" : ""}`} data-testid={`lane-head-${camera.id}`}>
        {chip ? <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} /> : null}
        <span className={chip ? "sr-only" : "strong lane-head-name"} title={camera.label}>
          {camera.label}
        </span>
        {/* the status as a coloured dot (as on the Cuts lanes), not a ▲ that reads as a warning for every status */}
        {badge && (
          <span className={`lane-dot ${statusClass(badge)}`} role="img" aria-label={`${camera.label}: ${statusLabel(badge)}`} title={`${camera.label}: ${statusLabel(badge)}`} />
        )}
        {unsynced.length > 0 && (
          <span className="lane-head-unsynced">
            {`${unsynced.length} not synced`}
            {manual && (
              <>
                {" · "}
                <Link to={`/p/${projectId}/sync?rec=${encodeURIComponent(manual.id)}`} aria-label={`Set offset for ${manualName}`}>
                  Set offset
                </Link>
              </>
            )}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={`tl-head lane-head${selected ? " selected" : ""}`} data-testid={`lane-head-${camera.id}`}>
      <div className="lane-head-top">
        {chip && <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} />}
        <span className="clamp lane-head-label" title={`${camera.label} · ${roleLabel(camera.role)}`}>
          <span className="strong">{camera.label}</span> <span className="muted">{roleLabel(camera.role)}</span>
        </span>
        {/* a dot, not a word badge: the camera's name keeps the room, the line below says what isn't synced */}
        {badge && (
          <span className={`lane-dot ${statusClass(badge)}`} title={statusLabel(badge)}>
            <span className="sr-only">{statusLabel(badge)}</span>
          </span>
        )}
      </div>
      {note && (
        <div className="lane-head-note clamp">
          {note.text}
          {note.more > 0 && <span className="muted">{` +${note.more} more`}</span>}
        </div>
      )}
      {unsynced.length > 0 && (
        <div className="lane-head-note clamp">
          {`${unsynced.length} not synced: `}
          {unsynced.map((r, i) => {
            const name = stemText(recordingLabel(r, camera));
            const st = unsyncedStatus[r.id];
            return (
              <span key={r.id}>
                {i > 0 && ", "}
                {name}{" "}
                {st === "manual_required" ? (
                  <Link to={`/p/${projectId}/sync?rec=${encodeURIComponent(r.id)}`} aria-label={`Set offset for ${name}`}>
                    Set offset
                  </Link>
                ) : st === "running" ? (
                  "Syncing…"
                ) : st === "failed" ? (
                  "Sync failed"
                ) : (
                  "Not synced yet"
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
});

interface Props {
  lane: LaneInfo;
  view: View;
  widthPx: number;
  /** ↵ on a block: seek to its start. */
  onSeek: (masterT: number) => void;
  /** the camera's colour once an edit exists (the collapsed summary line draws coverage in it) */
  color?: string;
}

/** One camera's coverage at master-time positions. */
function Lane({ lane, view, widthPx, onSeek, color }: Props) {
  const { camera, blocks } = lane;
  return (
    <div className="tl-lane" role="group" aria-label={`${camera.label} lane`} style={color ? ({ "--cam-color": color } as CSSProperties) : undefined}>
      {widthPx > 0 &&
        blocks.map((b) => {
          if (b.end < view.start || b.start > view.end) return null;
          const g = blockGeometry(b, view, widthPx);
          // clipped to the track; a clipped side loses its border so it reads as "continues"
          const left = Math.max(0, g.left);
          const right = Math.min(widthPx, g.left + g.width);
          const clip = `${g.left < 0 ? " clip-l" : ""}${g.left + g.width > widthPx ? " clip-r" : ""}`;
          const edge = b.status === "ok" ? "" : ` edge-${statusClass(b.status)}`;
          return (
            <button
              key={b.recId}
              type="button"
              className={`block${edge}${clip}${b.offline ? " hatch-offline" : ""}`}
              style={{ left: `${left}px`, width: `${right - left}px` }}
              title={`${camera.label} ${b.name}${b.suffix ? ` · ${b.suffix}` : ""}${b.reason ? `: ${b.reason}` : ""}`}
              aria-label={`${camera.label} ${b.name}${b.suffix ? ` ${b.suffix}` : ""}, ${spanTime(b.start)} to ${spanTime(b.end)}, ${statusLabel(b.status)}${b.reason ? `: ${b.reason}` : ""}${b.offline ? ", offline" : ""}`}
              // pointer clicks seek where they land (the track handles them); ↵ seeks to the start
              onClick={(e) => e.detail === 0 && onSeek(b.start)}
            >
              {right - left > NAME_MIN_PX && (
                <span className="block-name">
                  <span className="block-stem">{b.name}</span>
                  <RecSuffix suffix={b.suffix} />
                  {b.chapters > 1 && <span className="muted">{` +${b.chapters - 1}`}</span>}
                </span>
              )}
              {right - left <= NAME_MIN_PX && right - left > SUFFIX_MIN_PX && b.suffix && (
                <span className="block-name">
                  <RecSuffix suffix={b.suffix} />
                </span>
              )}
              {b.offline && <span className="block-off">Offline</span>}
            </button>
          );
        })}
    </div>
  );
}

export default memo(Lane);

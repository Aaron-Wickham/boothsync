import { memo } from "react";
import { Link } from "react-router-dom";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { statusClass, statusLabel } from "../lib/status";
import { formatClock } from "../lib/timecode";
import RecSuffix from "./RecSuffix";
import { fitLabel, textWidth } from "../lib/songMap";
import { camRow, HEAD_W } from "../lib/laneSizes";
import { fitsAfterName, headWidthFor, TrackHead } from "./TrackHead";
import { blockGeometry, type LaneInfo, type View } from "../lib/timeline";
import { roleLabel as presetRoleLabel } from "../lib/cameraOptions";
import CamChip from "./CamChip";

export const roleLabel = presetRoleLabel;

/** "1:40.0": block spans read aloud (DESIGN.md voice). */
export const spanTime = formatClock;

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
  /** the label column's width (px): the role shows only where it fits after the whole name */
  headW: number;
}

const LINE_UP = "Line up";
const DOT_W = 8;

/**
 * One line: the camera's chip, its name whole, its role if there is room, and its most urgent state as a dot. A
 * recording that needs an offset puts "Set offset" at the right (they can't be drawn on the track); every
 * recording that isn't synced is named in the tooltip and to a screen reader.
 */
export const LaneHead = memo(function LaneHead({ lane, projectId, selected, chip, headW }: HeadProps) {
  const { camera, badge, unsynced, unsyncedStatus, note } = lane;
  const role = roleLabel(camera.role);
  const manual = unsynced.find((r) => unsyncedStatus[r.id] === "manual_required");
  const nameOf = (r: LaneInfo["unsynced"][number]) => stemText(recordingLabel(r, camera));
  const missing = unsynced.length > 0 ? `${unsynced.length} not synced: ${unsynced.map((r) => `${nameOf(r)}${unsyncedStatus[r.id] === "failed" ? " (sync failed)" : unsyncedStatus[r.id] === "running" ? " (syncing)" : ""}`).join(", ")}` : "";
  const why = [note ? `${note.text}${note.more > 0 ? ` +${note.more} more` : ""}` : "", missing].filter(Boolean).join(" · ");
  const showRole = !manual && fitsAfterName(camera.label, role, headW, badge ? DOT_W : 0);
  return (
    <TrackHead
      row={camRow(camera.id)}
      testId={`lane-head-${camera.id}`}
      className={`lane-head${selected ? " selected" : ""}`}
      icon={chip ? <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} /> : "camera"}
      name={camera.label}
      title={[camera.label, role, missing].filter(Boolean).join(" · ")}
      extra={showRole ? role : null}
    >
      {badge && (
        <span className={`lane-dot ${statusClass(badge)}`} title={[statusLabel(badge), why].filter(Boolean).join(" · ")}>
          <span className="sr-only">{statusLabel(badge)}</span>
          {why && <span className="sr-only">{why}</span>}
        </span>
      )}
      {manual && (
        <Link className="t-caption" to={`/p/${projectId}/sync?rec=${encodeURIComponent(manual.id)}`} title={missing} aria-label={`Line up ${nameOf(manual)} by hand`}>
          {LINE_UP}
        </Link>
      )}
    </TrackHead>
  );
});

const AUTO_MAX = 220;
/** The label column's width when nobody has dragged it: the design's, or as wide as the longest camera name needs, up to
 *  AUTO_MAX (a longer name takes a second line, so the column never eats the tracks). */
export function autoHeadW(lanes: LaneInfo[]): number {
  const offset = Math.ceil(textWidth(LINE_UP, 12)) + 8;
  const widest = lanes.map((l) => headWidthFor(l.camera.label) + (Object.values(l.unsyncedStatus).includes("manual_required") ? offset : 0));
  return Math.min(AUTO_MAX, Math.max(HEAD_W.def, ...widest));
}

interface Props {
  lane: LaneInfo;
  view: View;
  widthPx: number;
  /** folded to a line: its recordings as thin bars, no names, nothing to press */
  folded?: boolean;
  /** ↵ on a block: seek to its start. */
  onSeek: (masterT: number) => void;
}

/** "Offline" with its padding (px). */
const OFFLINE_W = 66;

/** Where a camera has footage, as one thin line: a folded camera's row, and one of the lines of the folded group. */
export function CoverageLine({ lane, view, widthPx }: { lane: LaneInfo; view: View; widthPx: number }) {
  return (
    <span className="cov-line" aria-hidden="true">
      {widthPx > 0 &&
        lane.blocks.map((b) => {
          const g = blockGeometry(b, view, widthPx);
          const left = Math.max(0, g.left);
          const right = Math.min(widthPx, g.left + g.width);
          return right > left ? <span key={b.recId} className={b.offline ? "off" : undefined} style={{ left: `${left}px`, width: `${right - left}px` }} /> : null;
        })}
    </span>
  );
}

/** One camera's coverage at master-time positions. */
function Lane({ lane, view, widthPx, folded = false, onSeek }: Props) {
  const { camera, blocks } = lane;
  return (
    <div className="tl-lane" role="group" aria-label={`${camera.label} lane`} data-folded={folded || undefined}>
      {folded && <CoverageLine lane={lane} view={view} widthPx={widthPx} />}
      {!folded && widthPx > 0 &&
        blocks.map((b) => {
          if (b.end < view.start || b.start > view.end) return null;
          const g = blockGeometry(b, view, widthPx);
          // clipped to the track; a clipped side loses its border so it reads as "continues"
          const left = Math.max(0, g.left);
          const right = Math.min(widthPx, g.left + g.width);
          const clip = `${g.left < 0 ? " clip-l" : ""}${g.left + g.width > widthPx ? " clip-r" : ""}`;
          const edge = b.status === "ok" ? "" : ` edge-${statusClass(b.status)}`;
          // the whole name, or the folder that tells twins apart, or nothing: never cut mid-word
          const room = right - left - (b.offline ? OFFLINE_W : 0);
          const more = b.chapters > 1 ? ` +${b.chapters - 1}` : "";
          const full = `${b.name}${b.suffix ? ` · ${b.suffix}` : ""}${more}`;
          const shown = fitLabel(room, b.suffix ? [full, `· ${b.suffix}`] : [full, b.name]);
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
              {shown && (
                <span className="block-name">
                  {shown.startsWith(b.name) && <span className="block-stem">{b.name}</span>}
                  <RecSuffix suffix={b.suffix} />
                  {more && shown === full && <span className="muted">{more}</span>}
                </span>
              )}
              {b.offline && right - left >= OFFLINE_W && <span className="block-off">Offline</span>}
            </button>
          );
        })}
    </div>
  );
}

export default memo(Lane);

import { memo, useMemo, useState, type PointerEvent } from "react";
import { Link } from "react-router-dom";
import { recordingLabel, stemText } from "../lib/recordingLabel";
import { statusClass, statusLabel } from "../lib/status";
import { formatClock } from "../lib/timecode";
import type { Shot } from "../api/types";
import { cameraGaps, inUse, type Span } from "../lib/cameraRows";
import { shotAt } from "../lib/edit";
import { footageIn } from "../lib/editPanel";
import { textWidth } from "../lib/songMap";
import { camRow, HEAD_W } from "../lib/laneSizes";
import { fitsAfterName, headWidthFor, nameLines, TrackHead } from "./TrackHead";
import { blockGeometry, xToTime, type LaneInfo, type View } from "../lib/timeline";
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
const LINE_UP_W = Math.ceil(textWidth(LINE_UP, 12)) + 8;
const linksOut = (lane: LaneInfo) => Object.values(lane.unsyncedStatus).includes("manual_required");
/** More than two lines go in small type, which takes fewer (.lane-head.long). */
const linesOf = (lane: LaneInfo, headW: number, fontPx?: number) => nameLines(lane.camera.label, headW, linksOut(lane) ? LINE_UP_W : 0, fontPx);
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
      className={`lane-head${selected ? " selected" : ""}${linesOf(lane, headW) > 2 ? " long" : ""}`}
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
  const widest = lanes.map((l) => headWidthFor(l.camera.label) + (linksOut(l) ? LINE_UP_W : 0));
  return Math.min(AUTO_MAX, Math.max(HEAD_W.def, ...widest));
}

const LINE_PX = 13;
/** The least each camera's row can be so that its name shows whole (px); a one-line name asks for nothing. */
export function nameFloors(lanes: LaneInfo[], headW: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lanes) {
    const lines = linesOf(l, headW);
    if (lines > 1) out[camRow(l.camera.id)] = (lines > 2 ? linesOf(l, headW, 12) : lines) * LINE_PX + 2;
  }
  return out;
}

/** The cut the rows show, and what "Use" does; `onUse` null while the cut can't change. */
export interface CameraUse {
  shots: readonly Shot[];
  music: Span;
  onUse: ((shot: Shot, cameraId: string) => void) | null;
}

interface Props {
  lane: LaneInfo;
  use: CameraUse;
  /** the camera's colour (a CSS value) */
  color?: string;
  view: View;
  widthPx: number;
  /** folded to a line: only where the camera is used, nothing to press */
  folded?: boolean;
  /** ↵ on a recording: seek to its start. */
  onSeek: (masterT: number) => void;
}

const OFFLINE_W = 66;
/** A cut narrower than this can't be pointed at: the row then only shows use. */
const MIN_CUT_PX = 24;
const PAD = 4;

function place(s: Span, view: View, widthPx: number) {
  const g = blockGeometry(s, view, widthPx);
  const left = Math.max(0, g.left);
  return { left, width: Math.min(widthPx, g.left + g.width) - left, clipL: g.left < 0, clipR: g.left + g.width > widthPx };
}

/** Where the video shows the camera, as one thin line: a folded camera's row, and one of the lines of the folded group. */
export function UseLine({ lane, shots, color, view, widthPx }: { lane: LaneInfo; shots: readonly Shot[]; color?: string; view: View; widthPx: number }) {
  const spans = useMemo(() => inUse(shots, lane.camera.id), [shots, lane.camera.id]);
  return (
    <span className="cov-line" aria-hidden="true" style={{ "--shot-color": color } as React.CSSProperties}>
      {spans.map((s) => {
        const p = place(s, view, widthPx);
        return p.width > 0 ? <span key={s.start} style={{ left: `${p.left}px`, width: `${p.width}px` }} /> : null;
      })}
    </span>
  );
}

/**
 * One camera on Cuts: faint where it filmed, in its colour where the video uses it, hatched where it wasn't filming.
 * Pointing at a cut it isn't in offers "Use {camera}"; a plain click still moves the playhead.
 */
function Lane({ lane, use, color, view, widthPx, folded = false, onSeek }: Props) {
  const { camera, blocks } = lane;
  const [at, setAt] = useState<number | null>(null);
  const spans = useMemo(() => inUse(use.shots, camera.id), [use.shots, camera.id]);
  const gaps = useMemo(() => cameraGaps(lane, use.music), [lane, use.music]);

  const offer = () => {
    if (at === null || !use.onUse || folded) return null;
    const shot = shotAt(use.shots as Shot[], at);
    if (!shot || shot.camera_id === camera.id || footageIn(blocks, shot) === "none") return null;
    const p = place(shot, view, widthPx);
    if (p.width < MIN_CUT_PX) return null;
    const label = `Use ${camera.label}`;
    const w = textWidth(label, 13) + 24;
    // in the cut when it fits, else right beside it, so the pointer reaches it without leaving the row
    const left = p.width >= w + 2 * PAD ? p.left + PAD : p.left + p.width + w <= widthPx ? p.left + p.width : Math.max(0, p.left - w);
    return { shot, p, label, left };
  };
  const o = offer();
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest(".use-cam")) return;
    // a scrub in progress is never interrupted by a button under the pointer
    setAt(e.buttons || widthPx <= 0 ? null : xToTime(e.clientX - e.currentTarget.getBoundingClientRect().left, view, widthPx));
  };
  return (
    <div className="tl-lane" role="group" aria-label={`${camera.label} lane`} data-folded={folded || undefined} style={{ "--shot-color": color } as React.CSSProperties} onPointerMove={onPointerMove} onPointerLeave={() => setAt(null)}>
      {folded && <UseLine lane={lane} shots={use.shots} color={color} view={view} widthPx={widthPx} />}
      {!folded && widthPx > 0 && (
        <>
          {gaps.map((g) => {
            const p = place(g, view, widthPx);
            return p.width > 0 ? <span key={`g${g.start}`} className="cam-gap" title={`${camera.label} wasn't filming`} style={{ left: `${p.left}px`, width: `${p.width}px` }} /> : null;
          })}
          {blocks.map((b) => {
            if (b.end < view.start || b.start > view.end) return null;
            const p = place(b, view, widthPx);
            const edge = b.status === "ok" ? "" : ` edge-${statusClass(b.status)}`;
            return (
              <button
                key={b.recId}
                type="button"
                className={`block${edge}${p.clipL ? " clip-l" : ""}${p.clipR ? " clip-r" : ""}${b.offline ? " hatch-offline" : ""}`}
                style={{ left: `${p.left}px`, width: `${p.width}px` }}
                title={`${camera.label} ${b.name}${b.suffix ? ` · ${b.suffix}` : ""}${b.reason ? `: ${b.reason}` : ""}`}
                aria-label={`${camera.label} ${b.name}${b.suffix ? ` ${b.suffix}` : ""}, ${spanTime(b.start)} to ${spanTime(b.end)}, ${statusLabel(b.status)}${b.reason ? `: ${b.reason}` : ""}${b.offline ? ", offline" : ""}`}
                // pointer clicks seek where they land (the track handles them); ↵ seeks to the start
                onClick={(e) => e.detail === 0 && onSeek(b.start)}
              >
                {b.offline && p.width >= OFFLINE_W && <span className="block-off">Offline</span>}
              </button>
            );
          })}
          {spans.map((s) => {
            const p = place(s, view, widthPx);
            return p.width > 0 ? <span key={s.start} className="cam-use" aria-hidden="true" style={{ left: `${p.left}px`, width: `${Math.max(1, p.width)}px` }} /> : null;
          })}
          {o && (
            <>
              <span className="cam-aim" aria-hidden="true" style={{ left: `${o.p.left}px`, width: `${o.p.width}px` }} />
              <button
                type="button"
                className="use-cam"
                style={{ left: `${o.left}px` }}
                // the track under it scrubs on press: this press is the button's alone
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  use.onUse?.(o.shot, camera.id);
                  setAt(null);
                }}
              >
                {o.label}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}

export default memo(Lane);

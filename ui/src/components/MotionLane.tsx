import { memo, useMemo, type ReactNode } from "react";
import type { Shot } from "../api/types";
import { motionWedges } from "../lib/motionRow";
import type { View } from "../lib/timeline";

export function MotionLaneHead() {
  return (
    <div className="tl-head motion-head" data-testid="motion-head">
      <span className="strong">Motion</span>
    </div>
  );
}

interface Props {
  shots: Shot[];
  view: View;
  widthPx: number;
  /** drop lines through the row */
  overlay?: ReactNode;
}

/**
 * The Motion row, under the Cuts row: each shot's Motion as a wedge (zooming in grows across the
 * shot, zooming out shrinks), its height the zoom amount. Flash is not drawn. Decorative.
 */
function MotionLane({ shots, view, widthPx, overlay }: Props) {
  const wedges = useMemo(() => motionWedges(shots, view, widthPx), [shots, view, widthPx]);
  return (
    <div className="motion-lane" role="group" aria-label="Motion" data-testid="motion-lane">
      {wedges.map((w) => (
        <span
          key={w.key}
          className={`motion-wedge ${w.dir}`}
          style={{ left: `${w.left}px`, width: `${w.width}px`, height: `${Math.max(8, Math.round(w.height * 100))}%` }}
          aria-hidden="true"
        />
      ))}
      {overlay}
      {shots.length === 0 && <span className="lane-note">No cuts yet</span>}
      {shots.length > 0 && !shots.some((s) => s.effects.some((e) => e.kind === "motion")) && <span className="lane-note">No Motion on these shots</span>}
    </div>
  );
}

export default memo(MotionLane);

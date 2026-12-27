import type { CSSProperties } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Icon } from "../ui/Icon";
import { cameraCountKey, gridLayout } from "../lib/timeline";

const DEFAULT_CAMERAS = 2;
const MAX_REMEMBERED = 12;

/** Camera count of the last visit (the project isn't loaded yet); two, the common case, otherwise. */
function lastCameraCount(id: string): number {
  try {
    const raw = sessionStorage.getItem(cameraCountKey(id));
    const n = Number(raw);
    return raw !== null && Number.isInteger(n) && n >= 0 && n <= MAX_REMEMBERED ? n : DEFAULT_CAMERAS;
  } catch {
    return DEFAULT_CAMERAS;
  }
}

/** Loading layout for the Timeline in its final shape: tiles, a disabled transport, ruler, master lane and on Cuts one lane per camera. */
export default function TimelineSkeleton() {
  const { id = "" } = useParams();
  const n = lastCameraCount(id);
  const lanes = useLocation().pathname.endsWith("/cuts") ? n : 0;
  const layout = gridLayout(Math.max(1, n));
  return (
    <div className="tl-skeleton" aria-hidden="true">
      {n > 0 && (
        <div className="video-grid" style={{ "--cols": layout.cols, "--rows": layout.rows } as CSSProperties}>
          {layout.cells.slice(0, n).map((c, i) => (
            <span key={i} className="skeleton sk-tile" style={{ gridColumn: `${c.col} / span 2` }} />
          ))}
        </div>
      )}
      <div className="transport sk-transport-bar">
        <button type="button" className="btn play-btn" disabled tabIndex={-1}>
          <Icon name="play" />
        </button>
        <span className="skeleton sk-tc" />
      </div>
      <div className="timeline panel">
        <div className="tl-heads">
          <div className="tl-head ruler-head" />
          <div className="tl-head master-head">
            <span className="skeleton sk-head-label" />
          </div>
          {Array.from({ length: lanes }, (_, i) => (
            <div key={i} className="tl-head">
              <span className="skeleton sk-head-label" />
            </div>
          ))}
        </div>
        <div className="tl-tracks">
          <div className="tl-ruler" />
          <div className="tl-master">
            <span className="skeleton sk-fill" />
          </div>
          {Array.from({ length: lanes }, (_, i) => (
            <div key={i} className="tl-lane">
              <span className="skeleton sk-fill" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

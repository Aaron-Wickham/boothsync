import { Link } from "react-router-dom";
import type { CameraProblem } from "../lib/cameraRows";
import { textWidth } from "../lib/songMap";
import { blockGeometry, type View } from "../lib/timeline";
import { TrackHead } from "./TrackHead";

const GAP = 8;

/** The Cameras row's head while something is wrong; a camera nobody has lined up yet links to Sync. */
export function CameraProblemsHead({ projectId, lineUp }: { projectId: string; lineUp: { recId: string; camera: string }[] }) {
  return (
    <TrackHead icon="camera" name="Cameras" className="cam-problems-head">
      {lineUp.length > 0 && (
        <Link className="t-caption" to={`/p/${projectId}/sync?rec=${encodeURIComponent(lineUp[0].recId)}`} title={lineUp.map((x) => `${x.camera} isn't lined up`).join(" · ")} aria-label={`Line up ${lineUp[0].camera} by hand`}>
          Line up
        </Link>
      )}
    </TrackHead>
  );
}

/** One row for every camera: where one wasn't filming or is offline, each stretch with its line when there is room for it whole. */
export function CameraProblemsRow({ problems, lineUp, view, widthPx }: { problems: CameraProblem[]; lineUp: { camera: string }[]; view: View; widthPx: number }) {
  const at = problems
    .map((p) => {
      const g = blockGeometry(p, view, widthPx);
      return { p, l: Math.max(0, g.left), r: Math.min(widthPx, g.left + g.width) };
    })
    .filter((x) => x.r > x.l);
  let taken = 0; // where the last words end
  return (
    <div className="tl-lane cam-problems" role="group" aria-label="Camera problems">
      {at.map(({ p, l, r }, i) => {
        const next = at[i + 1]?.l ?? widthPx;
        const before = Math.max(taken, at[i - 1]?.r ?? 0);
        let label: { text: string; x: number } | null = null;
        for (const text of [p.text, p.who]) {
          const w = textWidth(text, 12) + GAP;
          const x = r + GAP + w <= next ? r + GAP : l - GAP - w >= before ? l - GAP - w : null;
          if (x === null) continue;
          label = { text, x };
          taken = x + w;
          break;
        }
        return (
          <span key={p.start} title={p.all.join(" · ")}>
            <span className="cam-gap" style={{ left: `${l}px`, width: `${Math.max(2, r - l)}px` }} />
            {label && <span className="cam-problem-text" aria-hidden={label.text !== p.text || undefined} style={{ left: `${label.x}px` }}>{label.text}</span>}
            {label?.text !== p.text && <span className="sr-only">{p.text}</span>}
          </span>
        );
      })}
      {at.length === 0 && lineUp.length > 0 && <span className="cam-problem-text" style={{ left: `${GAP}px` }}>{lineUp.length > 1 ? `${lineUp.length} cameras aren't lined up` : `${lineUp[0].camera} isn't lined up`}</span>}
    </div>
  );
}

import type { CSSProperties } from "react";
import { useLocation, useParams } from "react-router-dom";
import { camerasPx, camRow, DEFAULT_SIZES, defaultHeight, defaultPx, FOLDED_PX, RULER_PX } from "../lib/laneSizes";
import { cameraCountKey } from "../lib/timeline";
import { loadLayout, workRows } from "../lib/useWorkspaceLayout";
import { Icon } from "../ui/Icon";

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

/**
 * Loading layout for the timeline steps in their final shape, laid out as this Mac last had it: the picture, the
 * transport, every row of the timeline and the step's panel. The Clips page is a wall of tiles.
 */
export default function TimelineSkeleton() {
  const { id = "" } = useParams();
  const { pathname } = useLocation();
  if (pathname.endsWith("/clips"))
    return (
      <div className="tl-skeleton clip-grid" aria-hidden="true">
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className="skeleton clip-skeleton" />
        ))}
      </div>
    );
  if (pathname.endsWith("/export"))
    return (
      <div className="export-page tl-skeleton" aria-hidden="true">
        <div className="export-cols" data-cols="both">
          {[0, 1, 2].map((i) => (
            <span key={i} className="skeleton export-skeleton" />
          ))}
        </div>
      </div>
    );
  const n = lastCameraCount(id);
  const cameras = Array.from({ length: n }, (_, i) => String(i));
  const onCuts = pathname.endsWith("/cuts");
  const L = loadLayout();
  const picture = n > 0 && !L.videoCollapsed;
  // every row the step will show, top to bottom; off Cuts the music has the camera rows' room, less the one that says what is wrong
  const rows: [string, number][] = [
    ["songs", defaultPx("songs")],
    ["sections", defaultPx("sections")],
    ["music", defaultPx("music") + (onCuts ? 0 : camerasPx(DEFAULT_SIZES, cameras))],
    ...(n > 0 ? ([["cuts", defaultPx("cuts")], ["motion", defaultPx("motion")]] as [string, number][]) : []),
    ...(onCuts && n > 1 ? ([["cameras", FOLDED_PX]] as [string, number][]) : []),
    ...(onCuts ? cameras.map((c): [string, number] => [`camera-${c}`, defaultPx(camRow(c))]) : []),
  ];
  return (
    <div className="tl-screen tl-skeleton" aria-hidden="true" style={{ "--side-w": `${L.sideW}px` } as CSSProperties}>
      <div className="tl-work" data-side={L.side} data-panel={L.sideCollapsed ? "rail" : "open"} data-auto={picture && L.videoH === null ? "" : undefined} style={{ gridTemplateRows: workRows(L.videoH, picture) }}>
        {picture && (
          <div className="ws-pic">
            <div className="ws-video">
              <span className="skeleton sk-pic-one" />
            </div>
          </div>
        )}
        {picture && <div className="ws-hrow sk-hrow" />}
        <div className="ws-trans">
          <div className="transport">
            <button type="button" className="btn play-btn" disabled tabIndex={-1}>
              <Icon name="play" />
            </button>
            <span className="skeleton sk-tc" />
          </div>
        </div>
        <div className="ws-tl">
          <div className="timeline panel" style={{ "--tl-default-h": `${defaultHeight(cameras, n > 0, n > 0)}px` } as CSSProperties}>
            <div className="tl-heads">
              <div className="tl-head ruler-head" style={{ height: RULER_PX }} />
              {rows.map(([row, height]) => (
                <div key={row} className="tl-head" data-sk={row} style={{ height }}>
                  <span className="skeleton sk-head-label" />
                </div>
              ))}
            </div>
            <div className="tl-tracks">
              <div className="tl-ruler" />
              {rows.map(([row, height]) => (
                <div key={row} className="sk-track" style={{ height }}>
                  {row !== "cameras" && <span className="skeleton sk-fill" />}
                </div>
              ))}
            </div>
          </div>
        </div>
        {!L.sideCollapsed && (
          <div className="ws-side-slot" data-side={L.side}>
            <div className="panel side-panel">
              <div className="panel-head">
                <span className="skeleton sk-title" />
              </div>
              <div className="panel-body stack-gap">
                <span className="skeleton sk-block" />
                <span className="skeleton sk-block" />
                <span className="skeleton sk-block" />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

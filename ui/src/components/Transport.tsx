import { useId } from "react";
import type { Fps } from "../api/types";
import { signedTimecode } from "../lib/timeline";
import { formatTimecode } from "../lib/timecode";

export type VideoView = "program" | "cameras";

interface Props {
  playing: boolean;
  t: number;
  duration: number;
  fps: Fps;
  /** Why play is off ("Master audio is offline. Connect the drive."), null when it can play. */
  blocked: string | null;
  /** The master failed to load: a Retry sits next to the reason. */
  onRetryLoad: (() => void) | null;
  /** A passing state of the master ("Buffering master…", a refused play), null for none. */
  note: string | null;
  onToggle: () => void;
  zoomPos: number;
  /** Seconds visible, for the slider's spoken value. */
  visibleS: number;
  onZoomPos: (pos: number) => void;
  onZoomStep: (dir: 1 | -1) => void;
  onFit: () => void;
  canZoom: boolean;
  /** Program / Cameras: null (nothing rendered) until an edit exists. */
  viewMode?: { value: VideoView; onChange: (v: VideoView) => void } | null;
  /** Auto-follow was turned off by a manual pan: offer to turn it back on. */
  onFollow: (() => void) | null;
}

/** "29.97", "30", "23.976" */
export const fpsLabel = (fps: Fps): string => `${Number((fps.num / fps.den).toFixed(3))} fps`;

/** Sticky under the app bar, so play and the timecode never scroll away. */
export default function Transport(p: Props) {
  const tcLabel = useId();
  return (
    <div className="transport">
      <button type="button" className="btn play-btn" aria-label={p.playing ? "Pause" : "Play"} disabled={p.blocked !== null} onClick={p.onToggle}>
        <span aria-hidden="true">{p.playing ? "❚❚" : "▶"}</span>
      </button>
      <span id={tcLabel} className="sr-only">
        Playhead time
      </span>
      <span className="mono tc" role="timer" aria-live="off" aria-describedby={tcLabel}>
        {signedTimecode(p.t, p.fps)}
      </span>
      <span className="mono muted">{`/ ${formatTimecode(p.duration, p.fps)}`}</span>
      <span className="muted fps">{fpsLabel(p.fps)}</span>
      {p.viewMode && <ViewToggle {...p.viewMode} />}
      {p.blocked && (
        <span className="transport-note" role={p.onRetryLoad ? "alert" : undefined}>
          {p.blocked}
          {p.onRetryLoad && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" onClick={p.onRetryLoad}>
                Retry
              </button>
            </>
          )}
        </span>
      )}
      {!p.blocked && p.note && (
        <span className="muted transport-note" role="status">
          {p.note}
        </span>
      )}
      <div className="zoom row">
        {p.onFollow && (
          <button type="button" className="btn ghost" aria-label="Follow playhead" onClick={p.onFollow}>
            Follow
          </button>
        )}
        <button type="button" className="btn ghost" aria-label="Zoom out" disabled={!p.canZoom} onClick={() => p.onZoomStep(-1)}>
          −
        </button>
        <input
          type="range"
          className="zoom-slider"
          aria-label="Zoom"
          aria-valuetext={`${p.visibleS.toFixed(1)} s visible`}
          min={0}
          max={1000}
          value={p.zoomPos}
          disabled={!p.canZoom}
          onChange={(e) => p.onZoomPos(Number(e.target.value))}
        />
        <button type="button" className="btn ghost" aria-label="Zoom in" disabled={!p.canZoom} onClick={() => p.onZoomStep(1)}>
          +
        </button>
        <button type="button" className="btn" disabled={!p.canZoom} onClick={p.onFit}>
          Fit
        </button>
      </div>
    </div>
  );
}

const VIEWS: [VideoView, string][] = [
  ["program", "Program"],
  ["cameras", "Cameras"],
];

/** Program | Cameras (key P). A radiogroup: arrows move between the two. */
function ViewToggle({ value, onChange }: { value: VideoView; onChange: (v: VideoView) => void }) {
  return (
    <div
      className="segmented"
      role="radiogroup"
      aria-label="Video view"
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation(); // not a frame step
        const group = e.currentTarget; // React clears currentTarget once the handler returns
        const next = value === "program" ? "cameras" : "program";
        onChange(next);
        requestAnimationFrame(() => group.querySelector<HTMLElement>(`[data-view="${next}"]`)?.focus());
      }}
    >
      {VIEWS.map(([v, label]) => (
        <button key={v} type="button" role="radio" data-view={v} className="btn" aria-checked={value === v} tabIndex={value === v ? 0 : -1} aria-keyshortcuts="P" onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

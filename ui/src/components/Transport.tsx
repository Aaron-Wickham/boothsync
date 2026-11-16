import type { Fps } from "../api/types";
import { formatTimecode } from "../lib/timecode";

interface Props {
  playing: boolean;
  t: number;
  duration: number;
  fps: Fps;
  /** Why play is off ("Master audio is offline."), null when it can play. */
  blocked: string | null;
  /** Shown with a Retry when the master failed to load. */
  loadError: boolean;
  onRetryLoad: () => void;
  onToggle: () => void;
  zoomPos: number;
  onZoomPos: (pos: number) => void;
  onZoomStep: (dir: 1 | -1) => void;
  onFit: () => void;
  canZoom: boolean;
}

/** "29.97", "30", "23.976" */
export const fpsLabel = (fps: Fps): string => `${Number((fps.num / fps.den).toFixed(3))} fps`;

export default function Transport({ playing, t, duration, fps, blocked, loadError, onRetryLoad, onToggle, zoomPos, onZoomPos, onZoomStep, onFit, canZoom }: Props) {
  return (
    <div className="transport">
      <button type="button" className="btn play-btn" aria-label={playing ? "Pause" : "Play"} disabled={blocked !== null} onClick={onToggle}>
        <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
      </button>
      <span className="mono tc" role="timer" aria-live="off" aria-label="Playhead time">
        {formatTimecode(t, fps)}
      </span>
      <span className="mono muted">{`/ ${formatTimecode(duration, fps)}`}</span>
      <span className="muted fps">{fpsLabel(fps)}</span>
      {blocked && <span className="muted transport-note">{blocked}</span>}
      {!blocked && loadError && (
        <span className="transport-note" role="alert">
          Couldn't load the master audio.{" "}
          <button type="button" className="btn ghost inline-btn" onClick={onRetryLoad}>
            Retry
          </button>
        </span>
      )}
      <div className="zoom row">
        <button type="button" className="btn ghost" aria-label="Zoom out" disabled={!canZoom} onClick={() => onZoomStep(-1)}>
          −
        </button>
        <input
          type="range"
          className="zoom-slider"
          aria-label="Zoom"
          min={0}
          max={1000}
          value={zoomPos}
          disabled={!canZoom}
          onChange={(e) => onZoomPos(Number(e.target.value))}
        />
        <button type="button" className="btn ghost" aria-label="Zoom in" disabled={!canZoom} onClick={() => onZoomStep(1)}>
          +
        </button>
        <button type="button" className="btn" disabled={!canZoom} onClick={onFit}>
          Fit
        </button>
      </div>
    </div>
  );
}

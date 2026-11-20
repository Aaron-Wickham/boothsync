import { useId, type ReactNode } from "react";
import type { Fps } from "../api/types";
import { signedTimecode } from "../lib/timeline";
import { formatTimecode } from "../lib/timecode";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Icon } from "../ui/Icon";
import type { Density } from "../lib/laneSizes";
import { HistoryButtons, ShowTogglesRow, type ShowToggles, type TransportHistory } from "./TransportExtras";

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
  /** − / = step the zoom (the keyboard shortcuts call it; there are no buttons for it) */
  onZoomStep?: (dir: 1 | -1) => void;
  onFit: () => void;
  canZoom: boolean;
  /** Program / Cameras: null (nothing rendered) until an edit exists. */
  viewMode?: { value: VideoView; onChange: (v: VideoView) => void } | null;
  /** Auto-follow was turned off by a manual pan: offer to turn it back on. */
  onFollow: (() => void) | null;
  /** ↶ Undo / ↷ Redo over the one history (song map, edit, clips) */
  history?: TransportHistory;
  /** Show suggested drops / Show beat warnings */
  shows?: ShowToggles;
  /** step views beside Fit (Export: Show the start, Show the end) */
  views?: ReactNode;
  /** the Layout button after Fit (the timeline steps' workspace) */
  layout?: ReactNode;
  /** S / M / L for every lane's height (null: a size in between, from ⌥ + scroll or a drag) */
  laneDensity?: { value: Density | null; onChange: (d: Density) => void };
}

/** "29.97", "30", "23.976" */
export const fpsLabel = (fps: Fps): string => `${Number((fps.num / fps.den).toFixed(3))} fps`;

/** "31:35", or "1:02:03" past an hour: the set's length, short (frames are in the tooltip). */
export function shortDuration(s: number): string {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** Sticky under the app bar, so play and the timecode never scroll away. */
export default function Transport(p: Props) {
  const tcLabel = useId();
  return (
    <div className="transport">
      <button type="button" className="btn play-btn" aria-label={p.playing ? "Pause" : "Play"} title={p.playing ? "Pause (Space)" : "Play (Space)"} disabled={p.blocked !== null} onClick={p.onToggle}>
        <Icon name={p.playing ? "pause" : "play"} />
      </button>
      <span id={tcLabel} className="sr-only">
        Playhead time
      </span>
      <span className="mono tc" role="timer" aria-live="off" aria-describedby={tcLabel} title={`Timecode at ${fpsLabel(p.fps)}`}>
        {signedTimecode(p.t, p.fps)}
      </span>
      <span className="mono muted" title={`${formatTimecode(p.duration, p.fps)} · ${fpsLabel(p.fps)}`}>
        <span aria-hidden="true">{`/ ${shortDuration(p.duration)}`}</span>
        <span className="sr-only">{`/ ${formatTimecode(p.duration, p.fps)} · ${fpsLabel(p.fps)}`}</span>
      </span>
      {p.viewMode && <ViewToggle {...p.viewMode} />}
      {p.blocked && (
        <span className="transport-note" role={p.onRetryLoad ? "alert" : undefined}>
          {p.blocked}
          {p.onRetryLoad && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" onClick={p.onRetryLoad}>
                Try again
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
      {p.history && <HistoryButtons history={p.history} />}
      {p.shows && <ShowTogglesRow t={p.shows} />}
      <div className="zoom row">
        {p.onFollow && (
          <button type="button" className="btn ghost" aria-label="Follow playhead" onClick={p.onFollow}>
            Follow
          </button>
        )}
        <input
          type="range"
          className="zoom-slider"
          aria-label="Zoom"
          title="Zoom (− and = keys)"
          aria-valuetext={`${p.visibleS.toFixed(1)} s visible`}
          min={0}
          max={1000}
          value={p.zoomPos}
          disabled={!p.canZoom}
          onChange={(e) => p.onZoomPos(Number(e.target.value))}
        />
        {p.views}
        {p.laneDensity && (
          <span className="lane-density row" title="Lane height (⌥ + scroll; drag a lane's bottom edge for just that lane)">
            <Icon name="laneHeight" />
            <Segmented<Density | null>
              label="Lane height"
              size="sm"
              options={DENSITY_OPTIONS}
              value={p.laneDensity.value}
              onChange={(d) => d && p.laneDensity?.onChange(d)}
            />
          </span>
        )}
        <button type="button" className="btn" disabled={!p.canZoom} onClick={p.onFit}>
          <Icon name="fit" />
          Fit
        </button>
        {p.layout}
      </div>
    </div>
  );
}

const DENSITY_OPTIONS: RadioOption<Density | null>[] = [
  { value: "S", label: "S", title: "Short lanes" },
  { value: "M", label: "M", title: "Medium lanes" },
  { value: "L", label: "L", title: "Tall lanes" },
];

const VIEW_OPTIONS: RadioOption<VideoView>[] = [
  { value: "program", label: "Program", keyShortcuts: "P" },
  { value: "cameras", label: "Cameras", keyShortcuts: "P" },
];

/** Program | Cameras (key P). A radiogroup: arrows move between the two. */
function ViewToggle({ value, onChange }: { value: VideoView; onChange: (v: VideoView) => void }) {
  return <Segmented label="Video view" options={VIEW_OPTIONS} value={value} onChange={onChange} />;
}

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  /** where the view sits between the whole set (0) and the deepest zoom (1000), on the log scale of lib/timeline */
  zoomPos: number;
  /** Seconds visible: said in the zoom row's tooltip, and which preset is lit. */
  visibleS: number;
  onZoomPos: (pos: number) => void;
  /** Zoom so this many seconds show, around the playhead (the presets). Without it the presets go through `onZoomPos`. */
  onZoomSpan?: (seconds: number) => void;
  /** The length of the song under the playhead: the "Song" preset (left out when not given). */
  songS?: number | null;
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
    // one line in the timeline's column: compact controls (sm segments, icon Undo / Redo / Fit), labels whole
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
        <ZoomPresets {...p} />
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
        {/* an icon: the Set preset beside it already says "the whole set" in a word (kept compact so the row fits one line) */}
        <button type="button" className="btn icon-btn transport-fit" aria-label="Fit" disabled={!p.canZoom} title="Fit: show the whole set (⇧Z)" onClick={p.onFit}>
          <Icon name="fit" />
        </button>
        {p.layout}
      </div>
    </div>
  );
}

/** How close the view must be to a preset's span for it to be the lit one. */
const NEAR = 0.02;

/**
 * Zoom as presets beside Fit, in place of a slider: Set (everything), Song (the song under the playhead), 30 s and
 * 10 s around the playhead. A zoom in between (pinch, the − and = keys) lights none. The seconds in view are the
 * row's tooltip and its `data-visible-s`.
 */
function ZoomPresets(p: Props) {
  type Preset = "set" | "song" | "30" | "10";
  const song = p.songS != null && p.songS > 0 ? p.songS : null;
  const atSet = p.zoomPos <= 0;
  const near = (s: number) => Math.abs(p.visibleS - s) <= s * NEAR;
  const value: Preset | null = atSet ? "set" : song !== null && near(song) ? "song" : near(30) ? "30" : near(10) ? "10" : null;
  const options: RadioOption<Preset | null>[] = [
    { value: "set", label: "Set", title: "The whole set" },
    ...(song !== null ? [{ value: "song" as const, label: "Song", title: "The song at the playhead" }] : []),
    { value: "30", label: "30 s", title: "30 seconds around the playhead" },
    { value: "10", label: "10 s", title: "10 seconds around the playhead" },
  ];
  const toSpan = useSpanZoom(p);
  const pick = (v: Preset | null) => {
    if (v === "set") p.onFit();
    else if (v === "song" && song !== null) toSpan(song);
    else if (v === "30" || v === "10") toSpan(Number(v));
  };
  return (
    <span className="zoom-presets row" data-visible-s={p.visibleS.toFixed(1)} title={`${p.visibleS.toFixed(1)} s in view · − and = zoom, pinch too`}>
      <Segmented<Preset | null> label="Zoom" size="sm" options={options} value={value} onChange={pick} disabled={!p.canZoom} />
    </span>
  );
}

/**
 * Zoom to a span in seconds. With `onZoomSpan` that is one call. Without it (a screen that still only takes the
 * old slider position) the span is turned into a position on the same log scale: the scale's two ends are read
 * from the view itself (position 0 shows the longest span, 1000 the shortest), each step before the next paint.
 */
function useSpanZoom(p: Props): (seconds: number) => void {
  const [want, setWant] = useState<{ s: number; max: number | null; min: number | null; asked?: "max" | "min" } | null>(null);
  const live = useRef(p);
  live.current = p;
  useLayoutEffect(() => {
    if (!want) return;
    const { zoomPos, visibleS, onZoomPos } = live.current;
    // an end that was asked for and has come back is taken as it is, so a view that can't reach it never loops
    if (want.max === null) {
      if (zoomPos <= 0 || want.asked === "max") setWant({ ...want, max: visibleS, asked: undefined });
      else {
        setWant({ ...want, asked: "max" });
        onZoomPos(0);
      }
    } else if (want.min === null) {
      if (zoomPos >= 1000 || want.asked === "min") setWant({ ...want, min: visibleS, asked: undefined });
      else {
        setWant({ ...want, asked: "min" });
        onZoomPos(1000);
      }
    } else {
      setWant(null);
      const { max, min, s } = want;
      const to = Math.min(max, Math.max(min, s));
      onZoomPos(max > min ? (Math.log(max / to) / Math.log(max / min)) * 1000 : 0);
    }
    // each step waits for the view it asked for: the position and the seconds in view
  }, [want, p.zoomPos, p.visibleS]);
  return (seconds) => {
    if (p.onZoomSpan) p.onZoomSpan(seconds);
    else setWant({ s: seconds, max: p.zoomPos <= 0 ? p.visibleS : null, min: null });
  };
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
  return <Segmented label="Video view" size="sm" options={VIEW_OPTIONS} value={value} onChange={onChange} />;
}

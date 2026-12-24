import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Fps } from "../api/types";
import { signedTimecode } from "../lib/timeline";
import { formatTimecode } from "../lib/timecode";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Icon } from "../ui/Icon";
import { Button, IconButton } from "../ui/Button";
import { HistoryButtons, ViewMenu, type TransportHistory } from "./TransportExtras";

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
  /** what the View menu holds (TransportExtras: ShowSwitches, LaneHeight; Workspace: LayoutChoices) */
  menu?: ReactNode;
}

/** "29.97", "30", "23.976" */
export const fpsLabel = (fps: Fps): string => `${Number((fps.num / fps.den).toFixed(3))} fps`;

/** "31:35", or "1:02:03" past an hour: the set's length, short (frames are in the tooltip). */
export function shortDuration(s: number): string {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/**
 * The one bar between the picture and the timeline, the same on every step: Undo and Redo; play and the timecode;
 * Program or Cameras; the zoom. Everything else about how the screen looks is in the View menu at the right.
 */
export default function Transport(p: Props) {
  const tcLabel = useId();
  return (
    <div className="transport">
      {p.history && <HistoryButtons history={p.history} />}
      <div className="transport-group">
        <IconButton label={p.playing ? "Pause" : "Play"} title={p.playing ? "Pause (Space)" : "Play (Space)"} className="play-btn" disabled={p.blocked !== null} onClick={p.onToggle}>
          <Icon name={p.playing ? "pause" : "play"} />
        </IconButton>
        <span id={tcLabel} className="sr-only">
          Playhead time
        </span>
        <span className="mono tc" role="timer" aria-live="off" aria-describedby={tcLabel} title={`${shortDuration(p.duration)} long · ${fpsLabel(p.fps)}`}>
          {signedTimecode(p.t, p.fps)}
        </span>
        <span className="sr-only">{`of ${formatTimecode(p.duration, p.fps)} · ${fpsLabel(p.fps)}`}</span>
      </div>
      {p.viewMode && <ViewToggle {...p.viewMode} />}
      <div className="transport-group">
        <ZoomPresets {...p} />
        <IconButton label="Fit" title="Fit: show the whole set (⇧Z)" disabled={!p.canZoom} onClick={p.onFit}>
          <Icon name="fit" />
        </IconButton>
        {p.onFollow && (
          <Button size="sm" variant="ghost" aria-label="Follow playhead" title="Follow the playhead again" onClick={p.onFollow}>
            Follow
          </Button>
        )}
      </div>
      {p.menu && <ViewMenu>{p.menu}</ViewMenu>}
      {/* a passing state floats over the picture's foot: it never moves the bar, the picture or the timeline */}
      {(p.blocked || p.note) && (
        <span className="transport-note" role={p.blocked && p.onRetryLoad ? "alert" : "status"}>
          {p.blocked ?? p.note}
          {p.blocked && p.onRetryLoad && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" onClick={p.onRetryLoad}>
                Try again
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
}

/** How close the view must be to a preset's span for it to be the lit one. */
const NEAR = 0.02;

/**
 * Zoom as presets beside Fit, in place of a slider: Set (everything), 30 s and 10 s around the playhead. A zoom in between (pinch, the − and = keys) lights none. The seconds in view are the
 * row's tooltip and its `data-visible-s`.
 */
function ZoomPresets(p: Props) {
  type Preset = "set" | "30" | "10";
  const atSet = p.zoomPos <= 0;
  const near = (s: number) => Math.abs(p.visibleS - s) <= s * NEAR;
  const value: Preset | null = atSet ? "set" : near(30) ? "30" : near(10) ? "10" : null;
  const options: RadioOption<Preset | null>[] = [
    { value: "set", label: "Set", title: "The whole set" },
    { value: "30", label: "30 s", title: "30 seconds around the playhead" },
    { value: "10", label: "10 s", title: "10 seconds around the playhead" },
  ];
  const toSpan = useSpanZoom(p);
  const pick = (v: Preset | null) => {
    if (v === "set") p.onFit();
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

const VIEW_OPTIONS: RadioOption<VideoView>[] = [
  { value: "program", label: "Program", keyShortcuts: "P" },
  { value: "cameras", label: "Cameras", keyShortcuts: "P" },
];

/** Program | Cameras (key P). A radiogroup: arrows move between the two. */
function ViewToggle({ value, onChange }: { value: VideoView; onChange: (v: VideoView) => void }) {
  return <Segmented label="Video view" size="sm" options={VIEW_OPTIONS} value={value} onChange={onChange} />;
}

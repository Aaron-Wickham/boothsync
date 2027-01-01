import { useId, type ReactNode } from "react";
import type { Fps } from "../api/types";
import { signedTimecode } from "../lib/timeline";
import { formatTimecode } from "../lib/timecode";
import { Slider } from "../ui/Slider";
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
  /** what Fit width fits, when it isn't the whole set ("Fit the whole clip") */
  whole?: string;
  /** Why play is off ("Master audio is offline. Connect the drive."), null when it can play. */
  blocked: string | null;
  /** The master failed to load: a Retry sits next to the reason. */
  onRetryLoad: (() => void) | null;
  /** A passing state of the master ("Buffering master…", a refused play), null for none. */
  note: string | null;
  onToggle: () => void;
  /** where the view sits between the whole set (0) and the deepest zoom (1000), on the log scale of lib/timeline */
  zoomPos: number;
  /** Seconds in view: said in the zoom slider's tooltip. */
  visibleS: number;
  onZoomPos: (pos: number) => void;
  onFit: () => void;
  canZoom: boolean;
  /** Program / Cameras: null (nothing rendered) until an edit exists. */
  viewMode?: { value: VideoView; onChange: (v: VideoView) => void } | null;
  /** stands in the Program / Cameras place (Colour's Before and After) */
  stage?: ReactNode;
  /** the rows' heights: where they sit between the smallest (0) and the tallest (100); null hides the pair */
  rowZoom?: { pos: number; onPos: (pos: number) => void; onFit: () => void } | null;
  /** a scrub lands on the beat (G); `why`: what it waits for, when there is nothing to land on */
  snap?: { on: boolean; why: string | null; onToggle: () => void } | null;
  /** ↶ Undo / ↷ Redo over the one history (song map, edit, clips) */
  history?: TransportHistory;
  /** what the View menu holds (TransportExtras: ShowSwitches, ResetRows; Workspace: LayoutChoices) */
  menu?: ReactNode;
  /** the step's own button, last in the bar (Sets: New set here) */
  end?: ReactNode;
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
 * Program or Cameras; Snap; the zoom in time and the height of the rows, each a Fit button and a slider. Everything else about how the screen looks is in the View menu at the right.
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
      {p.stage ?? (p.viewMode && <ViewToggle {...p.viewMode} />)}
      {p.snap && (
        <Button size="sm" variant="ghost" className="transport-snap" aria-pressed={p.snap.on && !p.snap.why} aria-keyshortcuts="G" title={p.snap.why ?? "Snap to the beat (G)"} disabled={!!p.snap.why} onClick={p.snap.onToggle}>
          <Icon name="snap" />
          Snap
        </Button>
      )}
      <div className="transport-group transport-zoom" data-visible-s={p.visibleS.toFixed(1)}>
        <IconButton label="Fit width" title={`${p.whole ?? "Fit the whole set"} (\\)`} disabled={!p.canZoom} onClick={p.onFit}>
          <Icon name="fitWidth" />
        </IconButton>
        <Slider label="Zoom in time" title="Zoom in time (− and =, or pinch)" max={1000} value={p.zoomPos} text={`${secondsText(p.visibleS)} in view`} disabled={!p.canZoom} onChange={p.onZoomPos} />
        {p.rowZoom && (
          <>
            <IconButton label="Fit height" title="Fit all rows" onClick={p.rowZoom.onFit}>
              <Icon name="fitHeight" />
            </IconButton>
            <Slider label="Row height" title="Row height (⌥ + scroll)" max={100} value={p.rowZoom.pos} text={`${Math.round(p.rowZoom.pos)}%`} onChange={p.rowZoom.onPos} />
          </>
        )}
      </div>
      {p.menu && <ViewMenu>{p.menu}</ViewMenu>}
      {p.end}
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

const secondsText = (s: number) => (s < 90 ? `${Math.round(s)} seconds` : `${Math.round(s / 60)} minutes`);

const VIEW_OPTIONS: RadioOption<VideoView>[] = [
  { value: "program", label: "Program", keyShortcuts: "P" },
  { value: "cameras", label: "Cameras", keyShortcuts: "P" },
];

/** Program | Cameras (key P). A radiogroup: arrows move between the two. */
function ViewToggle({ value, onChange }: { value: VideoView; onChange: (v: VideoView) => void }) {
  return <Segmented label="Video view" size="sm" options={VIEW_OPTIONS} value={value} onChange={onChange} />;
}

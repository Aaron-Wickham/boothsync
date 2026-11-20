import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Fps, Grid } from "../api/types";
import { peakScale, prepare, token } from "../lib/canvas";
import { beatLines } from "../lib/songMap";
import {
  frameTicks,
  signedTimecode,
  tickLabel,
  tickStep,
  tickTimes,
  timeToX,
  wheelPixels,
  xToTime,
  type LaneInfo,
  type View,
} from "../lib/timeline";
import type { MasterPeaks } from "../lib/useMasterPeaks";
import { rowAttrs, type StepRows } from "../lib/stepRows";
import { bandHeights, bandScale, usableBands } from "../lib/waveBands";
import { MotionLaneHead } from "./MotionLane";
import { useCanvasSize } from "./CheckPointStrip";
import Lane, { LaneHead, type CamChipInfo } from "./Lane";
import { LaneGrip } from "./LaneGrip";
import { Divider } from "../ui/Divider";
import { HEAD_W, laneVars, type LaneSizesApi } from "../lib/laneSizes";
import { Icon } from "../ui/Icon";
import type { TimelineRow } from "../lib/stepRows";

export type MasterState = "ok" | "offline" | "unset";

/** The song map's pieces (Phase 2a), placed by the timeline so they share its view, width and playhead. */
export interface SongMapSlots {
  /** head cell beside the strip */
  head: ReactNode;
  /** songs row + parts row, between the ruler and the master lane */
  strip: ReactNode;
  /** drop lines through the master lane */
  masterOverlay: ReactNode;
  /** the effective beat grid, drawn in the master waveform canvas */
  grid: Grid | null;
  /** draw the grid at the disabled 45% (an out-of-date analysis) */
  gridDim: boolean;
}

/** a press that moves less than this is a click, not a scrub */
const CLICK_SLOP_PX = 4;

interface Props {
  projectId: string;
  lanes: LaneInfo[];
  view: View;
  /** Playhead range (the master plus camera pre-roll and tail). */
  extent: View;
  widthPx: number;
  onWidth: (px: number) => void;
  t: number;
  /** While playing, the slider reports whole seconds so screen readers don't chatter every frame. */
  playing: boolean;
  fps: Fps;
  masterDuration: number;
  master: MasterState;
  peaks: { span: MasterPeaks | null; error: boolean; retry: () => void };
  selectedCam: string | null;
  /** Pointer seeking: down, each move while dragging, release. */
  onScrub: (t: number, phase: "start" | "move" | "end") => void;
  /** the time of an edge being dragged: a guide line through every row */
  dragGuide?: number | null;
  /** ↵ on a coverage block. */
  onSeek: (t: number) => void;
  /** a plain click (no drag) on the tracks' background, not on a cut, a section or any other block (Cuts: the whole set) */
  onBackground?: () => void;
  /** Zoom (factor > 1 zooms in) around a time. */
  onZoomAt: (factor: number, anchorT: number) => void;
  /** Pan, seconds. */
  onPan: (dt: number) => void;
  songMap?: SongMapSlots;
  /**
   * The EDIT lane (Phase 2b): its head cell and its track row, between the master lane and the camera lanes;
   * `motion` is the Motion row under it.
   */
  edit?: { head: ReactNode; lane: ReactNode; motion?: ReactNode; motionLabel?: string; chips?: Record<string, CamChipInfo> } | null;
  /** which rows the step lights, and their sizes (lib/stepRows); absent: every row lit at full size */
  rows?: StepRows;
  /** clip bookmarks along the top of the ruler (decorative; the Clips list is how you act on them) */
  clipMarks?: { id: string; start: number; end: number; current: boolean }[];
  /** drawn over every row under the playhead (the Export step's Start and End handles) */
  overlay?: ReactNode;
  /** lane heights and the names column's width (absent: the design's sizes, nothing to drag) */
  sizing?: LaneSizesApi;
}

/** Pinch (ctrl + wheel) deltas are small; a ⌘/⌥ + wheel is a mouse wheel. */
const PINCH_ZOOM = 0.01;
const WHEEL_ZOOM = 0.002;

interface WaveProps {
  span: MasterPeaks | null;
  view: View;
  widthPx: number;
  dim: boolean;
  grid: Grid | null;
  gridDim: boolean;
}

/** The master waveform; the beat grid is drawn under the peaks once a beat is at least 8 px wide. */
function MasterWave({ span, view, widthPx, dim, grid, gridDim }: WaveProps) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(box);
  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c || widthPx <= 0) return;
    const p = prepare(c, widthPx, el.clientHeight);
    if (!p) return;
    const { ctx, h } = p;
    const lines = grid ? beatLines(grid, view, widthPx) : [];
    if (lines.length) {
      const down = token(el, "--border-strong");
      const beat = token(el, "--border");
      ctx.globalAlpha = gridDim ? 0.45 : 1;
      for (const l of lines) {
        ctx.fillStyle = l.down ? down : beat;
        ctx.fillRect(Math.round(l.x), 0, 1, h);
      }
      ctx.globalAlpha = 1;
    }
    if (!span || span.peaks.length < 2) return;
    const mid = h / 2;
    const n = span.peaks.length / 2;
    // the last fetched span, mapped into the current view: stretched while new peaks load, never blanked
    const x0 = timeToX(span.start, view, widthPx);
    const bw = (timeToX(span.end, view, widthPx) - x0) / n;
    const bands = usableBands(span);
    if (bands) {
      // per bucket, mirrored around the centre line: high outermost, then mid, then low at the centre
      const scale = bandScale(bands);
      const heights = Array.from({ length: n }, (_, i) => bandHeights(bands, i, mid - 2, scale));
      for (const band of ["high", "mid", "low"] as const) {
        ctx.fillStyle = token(el, `--wave-${band}`);
        for (let i = 0; i < n; i++) {
          const x = x0 + i * bw;
          if (x + bw < 0 || x > widthPx) continue;
          const hh = heights[i][band];
          if (hh > 0) ctx.fillRect(x, mid - hh, Math.max(1, bw), Math.max(1, 2 * hh));
        }
      }
      return;
    }
    const k = peakScale(span.peaks);
    ctx.fillStyle = token(el, "--wave-master");
    for (let i = 0; i < n; i++) {
      const x = x0 + i * bw;
      if (x + bw < 0 || x > widthPx) continue;
      const top = mid - (span.peaks[2 * i + 1] / k) * (mid - 2);
      const bot = mid - (span.peaks[2 * i] / k) * (mid - 2);
      ctx.fillRect(x, top, Math.max(1, bw), Math.max(1, bot - top));
    }
  }, [span, view.start, view.end, widthPx, size, grid, gridDim]);
  return (
    <div ref={box} className={`tl-wave${dim ? " dim" : ""}`} data-bands={usableBands(span) ? "true" : "false"}>
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  );
}

/** Veils over the parts of a row before master 0 and after the master's end (camera pre-roll and tail). */
export function OutsideMaster({ view, widthPx, masterDuration }: { view: View; widthPx: number; masterDuration: number }) {
  if (widthPx <= 0) return null;
  const x0 = Math.min(widthPx, Math.max(0, timeToX(0, view, widthPx)));
  const x1 = Math.min(widthPx, Math.max(0, timeToX(masterDuration, view, widthPx)));
  return (
    <>
      {x0 > 0 && <span className="outside-master" style={{ left: 0, width: `${x0}px` }} aria-hidden="true" />}
      {x1 < widthPx && <span className="outside-master" style={{ left: `${x1}px`, width: `${widthPx - x1}px` }} aria-hidden="true" />}
    </>
  );
}

/** Ruler, master lane and one lane per camera under a shared playhead. Click or drag anywhere on the tracks seeks. */
export default function Timeline(props: Props) {
  const { projectId, lanes, view, extent, widthPx, onWidth, t, playing, fps, masterDuration, master, peaks, selectedCam, onSeek, songMap, edit, clipMarks, rows, overlay, dragGuide, sizing } = props;
  const tracks = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  // The folded camera line may wrap in the head column; the tracks column follows its height so the
  // coverage bars stay level with their chips (heads and tracks are separate columns).
  const camHeads = useRef<HTMLDivElement>(null);
  const hasLanes = lanes.length > 0;
  const camTracks = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const head = camHeads.current;
    const track = camTracks.current;
    if (!head || !track || typeof ResizeObserver === "undefined") return;
    const sync = () => track.style.setProperty("--cam-line-actual", `${head.getBoundingClientRect().height}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(head);
    return () => ro.disconnect();
  }, [hasLanes]);
  const size = useCanvasSize(tracks);
  const live = useRef(props);
  live.current = props;

  useLayoutEffect(() => {
    if (tracks.current) onWidth(tracks.current.clientWidth);
  }, [size, onWidth]);

  // Zoom needs a modifier (pinch is ctrl + wheel on a trackpad), so a plain wheel still scrolls the page.
  // The listener sits on the whole timeline (heads, ruler and tracks), and any sideways part of a swipe is taken here,
  // so a two-finger swipe over the timeline pans it and never becomes the browser's Back gesture.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // a dialog or menu opened from the timeline (they render inside it) scrolls itself, never the timeline behind
      if (e.target instanceof Element && e.target.closest(".overlay, .menu, .popover")) return;
      const p = live.current;
      const box = tracks.current;
      if (p.widthPx <= 0 || !box) return;
      const dx = wheelPixels(e.deltaX, e.deltaMode, p.widthPx);
      const dy = wheelPixels(e.deltaY, e.deltaMode, p.widthPx);
      const secPerPx = (p.view.end - p.view.start) / p.widthPx;
      if (e.altKey && !e.ctrlKey && !e.metaKey && p.sizing) {
        // ⌥ + scroll: every lane taller or shorter
        e.preventDefault();
        if (dy) p.sizing.scaleBy(Math.exp(-dy * WHEEL_ZOOM));
      } else if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        // over the heads, zoom around the tracks' nearest edge
        const x = Math.min(p.widthPx, Math.max(0, e.clientX - box.getBoundingClientRect().left));
        p.onZoomAt(Math.exp(-dy * (e.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM)), xToTime(x, p.view, p.widthPx));
      } else if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        e.preventDefault();
        p.onPan((e.shiftKey && !dx ? dy : dx) * secPerPx);
      } else if (dx !== 0) {
        // mostly vertical with a little sideways drift: scroll the page ourselves, without the drift
        e.preventDefault();
        window.scrollBy(0, dy);
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("a, .lane-note")) return;
    e.preventDefault(); // no text selection or focus jump while scrubbing
    const el = e.currentTarget;
    el.setPointerCapture?.(e.pointerId);
    const at = (clientX: number) => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, clientX - el.getBoundingClientRect().left));
      return xToTime(x, p.view, p.widthPx);
    };
    live.current.onScrub(at(e.clientX), "start");
    const x0 = e.clientX;
    const empty = !(e.target as Element).closest("button, a, [role='button'], .edit-lane");
    let dragged = false;
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x0) > CLICK_SLOP_PX) dragged = true;
      live.current.onScrub(at(ev.clientX), "move");
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (el.hasPointerCapture?.(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
      live.current.onScrub(at(ev.clientX), "end");
      if (empty && !dragged && ev.type === "pointerup" && Math.abs(ev.clientX - x0) <= CLICK_SLOP_PX) live.current.onBackground?.();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const frames = frameTicks(view, widthPx, fps);
  const step = widthPx > 0 && !frames ? tickStep(view.end - view.start, widthPx) : 0;
  const ticks = step ? tickTimes(view, step) : [];
  const phX = widthPx > 0 ? timeToX(t, view, widthPx) : -1;
  const guideX = widthPx > 0 && dragGuide != null ? timeToX(dragGuide, view, widthPx) : -1;
  const ariaT = playing ? Math.floor(t) : t;

  const grip = (row: TimelineRow, name: string) =>
    sizing ? <LaneGrip name={name} factor={sizing.sizes.rows[row] ?? 1} onChange={(f) => sizing.setRow(row, f)} /> : null;
  const headW = sizing?.sizes.headW ?? HEAD_W.def;

  return (
    <section ref={root} className="timeline panel" aria-label="Timeline" style={sizing ? laneVars(sizing.sizes) : undefined}>
      <div className="tl-heads">
        <div className="tl-head ruler-head" />
        {songMap && (
          <div className="tl-row lane-sized" {...rowAttrs("sections", rows?.sections)}>
            {songMap.head}
            {grip("sections", "Song map")}
          </div>
        )}
        <div className="tl-head master-head strong lane-sized" {...rowAttrs("music", rows?.music)}>
          <Icon name="music" className="lane-icon" />
          Music
          {grip("music", "Music")}
        </div>
        {edit && (
          <div className="tl-row lane-sized" {...rowAttrs("cuts", rows?.cuts)}>
            {edit.head}
            {grip("cuts", "Cuts")}
          </div>
        )}
        {edit?.motion && (
          <div className="tl-row lane-sized" {...rowAttrs("motion", rows?.motion)}>
            <MotionLaneHead label={edit.motionLabel} />
            {grip("motion", "Motion")}
          </div>
        )}
        {lanes.length > 0 && (
          <div ref={camHeads} className="tl-row tl-cam-heads lane-sized" {...rowAttrs("cameras", rows?.cameras)}>
            {lanes.map((l) => (
              <LaneHead
                key={l.camera.id}
                lane={l}
                projectId={projectId}
                selected={l.camera.id === selectedCam}
                chip={edit?.chips?.[l.camera.id] ?? null}
                compact={rows?.cameras.size === "line"}
              />
            ))}
            {grip("cameras", "Cameras")}
          </div>
        )}
        {sizing && (
          <Divider
            orientation="vertical"
            label="Lane names width"
            className="tl-head-divider"
            value={headW}
            min={HEAD_W.min}
            max={HEAD_W.max}
            onChange={sizing.setHeadW}
            onReset={() => sizing.setHeadW(null)}
          />
        )}
      </div>
      <div ref={tracks} className="tl-tracks" data-testid="tracks" onPointerDown={onPointerDown}>
        <div
          className="tl-ruler"
          data-testid="ruler"
          role="slider"
          tabIndex={0}
          aria-label="Playhead"
          aria-valuemin={Math.round(extent.start * 1000) / 1000}
          aria-valuemax={Math.round(extent.end * 1000) / 1000}
          aria-valuenow={Math.round(ariaT * 1000) / 1000}
          aria-valuetext={signedTimecode(ariaT, fps)}
        >
          {clipMarks?.map((c) => {
            const x0 = Math.max(0, timeToX(c.start, view, widthPx));
            const x1 = Math.min(widthPx, timeToX(c.end, view, widthPx));
            return x1 - x0 >= 1 ? <span key={c.id} className={c.current ? "clip-mark current" : "clip-mark"} style={{ left: `${x0}px`, width: `${x1 - x0}px` }} aria-hidden="true" /> : null;
          })}
          <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
          {frames?.lines.map((s) => (
            <span key={`f${s}`} className="frame-line" style={{ left: `${timeToX(s, view, widthPx)}px` }} aria-hidden="true" />
          ))}
          {frames?.labels.map((l) => (
            <span key={`l${l.t}`} className="tick mono" style={{ left: `${timeToX(l.t, view, widthPx)}px` }}>
              {l.text}
            </span>
          ))}
          {ticks.map((s) => (
            <span key={s} className="tick mono" style={{ left: `${timeToX(s, view, widthPx)}px` }}>
              {tickLabel(s)}
            </span>
          ))}
        </div>
        {songMap && (
          <div className="tl-row" {...rowAttrs("sections", rows?.sections)}>
            {songMap.strip}
          </div>
        )}
        <div className={`tl-master${master === "offline" ? " hatch-offline" : ""}`} data-testid="master-lane" {...rowAttrs("music", rows?.music)}>
          {master === "ok" && (
            <MasterWave span={peaks.span} view={view} widthPx={widthPx} dim={peaks.error} grid={songMap?.grid ?? null} gridDim={songMap?.gridDim ?? false} />
          )}
          {songMap?.masterOverlay}
          <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
          {master === "offline" && <span className="lane-note">Master audio is offline. Connect the drive.</span>}
          {master === "unset" && <span className="lane-note">No master audio yet.</span>}
          {master === "ok" && peaks.error && (
            <span className="lane-note">
              Waveform unavailable.{" "}
              <button type="button" className="btn ghost inline-btn" onClick={peaks.retry}>
                Try again
              </button>
            </span>
          )}
        </div>
        {edit && (
          <div className="tl-row" {...rowAttrs("cuts", rows?.cuts)}>
            {edit.lane}
          </div>
        )}
        {edit?.motion && (
          <div className="tl-row" {...rowAttrs("motion", rows?.motion)}>
            {edit.motion}
          </div>
        )}
        {lanes.length > 0 && (
          <div ref={camTracks} className="tl-row tl-cams" {...rowAttrs("cameras", rows?.cameras)}>
            {lanes.map((l) => (
              <Lane key={l.camera.id} lane={l} view={view} widthPx={widthPx} onSeek={onSeek} color={edit?.chips?.[l.camera.id]?.color} />
            ))}
            {songMap?.masterOverlay}
          </div>
        )}
        {overlay}
        {guideX >= 0 && guideX <= widthPx && (
          <div className={guideX > widthPx - 110 ? "tl-drag-guide to-left" : "tl-drag-guide"} data-testid="drag-guide" style={{ left: `${guideX}px` }} aria-hidden="true">
            <span className="tl-drag-guide-time mono">{signedTimecode(dragGuide ?? 0, fps)}</span>
          </div>
        )}
        {phX >= 0 && phX <= widthPx && <div className="tl-playhead" style={{ left: `${phX}px` }} aria-hidden="true" />}
      </div>
    </section>
  );
}

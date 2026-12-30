import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import PlayheadLine from "./PlayheadLine";
import { usePlayheadSelect, type PlayheadStore } from "../lib/playhead";
import type { AnalysisData, Fps, Grid } from "../api/types";
import type { SnapHit } from "../lib/snap";
import SnapGrid from "./SnapGrid";
import { peakScale, prepare, token } from "../lib/canvas";
import { beatLines, textWidth } from "../lib/songMap";
import {
  frameTicks,
  signedTimecode,
  smallTicks,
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
import { CameraProblemsHead, CameraProblemsRow } from "./CameraProblems";
import Lane, { autoHeadW, LaneHead, UseLine, type CamChipInfo, type CameraUse } from "./Lane";
import { FoldButton, TrackHead } from "./TrackHead";
import { panAtEdge, useWindowDrag } from "./useWindowDrag";
import { Divider } from "../ui/Divider";
import type { RoomRow } from "../lib/useRoomSound";
import { cameraProblems, toLineUp } from "../lib/cameraRows";
import { CAMERAS, cameraGroup, camerasPx, camRow, DEFAULT_SIZES, defaultHeight, CHECK_PX, LIGHT_PX, PROBLEM_PX, ROW_PX, rowPx, rowsShown, RULER_PX, foldedRows, HEAD_W, isFolded, laneVars, rowVar, RowToolsContext, type LaneSizesApi, type RowTools } from "../lib/laneSizes";
import { Icon } from "../ui/Icon";

export type MasterState = "ok" | "offline" | "unset";

/** The song map's pieces (Phase 2a), placed by the timeline so they share its view, width and playhead. */
export interface SongMapSlots {
  /** head cell beside the strip */
  head: ReactNode;
  /** songs row + parts row, between the ruler and the master lane */
  strip: ReactNode;
  /** drop lines through the Music row (the Cuts row draws its own; no other row has them) */
  masterOverlay: ReactNode;
  /** the effective beat grid, drawn in the master waveform canvas */
  grid: Grid | null;
  /** draw the grid at the disabled 45% (an out-of-date analysis) */
  gridDim: boolean;
}

/** the room a time keeps from the ruler's left end (px) */
const TICK_EDGE_PX = 4;
/** What a scrub lands on while Snap is on (lib/snap). */
export interface TimelineSnap {
  data: AnalysisData;
  at: (t: number, view: View, widthPx: number) => SnapHit | null;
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
  /** the playhead's time (audit U1): only the playhead line and the ruler's value read it, so a frame of playback never renders the rows */
  playhead: PlayheadStore;
  /** While playing, the slider reports whole seconds so screen readers don't chatter every frame. */
  playing: boolean;
  fps: Fps;
  masterDuration: number;
  master: MasterState;
  /** what the music's row says while it can't be read */
  masterNote?: string;
  peaks: { span: MasterPeaks | null; error: boolean; retry: () => void };
  selectedCam: string | null;
  /** Pointer seeking: down, each move while dragging, release. */
  onScrub: (t: number, phase: "start" | "move" | "end") => void;
  /** the time of an edge being dragged: a guide line through every row */
  dragGuide?: number | null;
  /** Snap is on: where a scrub at a time lands (null: nowhere, it stays under the pointer), and the grid it lands on */
  snap?: TimelineSnap | null;
  /** ↵ on a coverage block. */
  onSeek: (t: number) => void;
  /** a plain click (no drag) on the tracks' background, not on a cut, a section or any other block (Cuts: the whole set) */
  onBackground?: () => void;
  /** Zoom (factor > 1 zooms in) around a time. */
  onZoomAt: (factor: number, anchorT: number) => void;
  /** Pan, seconds. */
  onPan: (dt: number) => void;
  /** a scrub held at the view's edge moves the view (following is left as it is) */
  onScrubPan?: (dt: number) => void;
  songMap?: SongMapSlots;
  /** the room sound under the music (folded until opened); absent when the project has none */
  room?: RoomRow | null;
  /**
   * The EDIT lane (Phase 2b): its head cell and its track row, between the master lane and the camera lanes;
   * `motion` is the Motion row under it.
   */
  edit?: { head: ReactNode; lane: ReactNode; motion?: ReactNode; /** a Motion change wasn't saved: its row says so, with this */ onRetryMotion?: () => void; chips?: Record<string, CamChipInfo> } | null;
  /** the Light row under them, where the room's light changes (the Colour step) */
  light?: { head: ReactNode; lane: ReactNode } | null;
  /** the To check row, first under the ruler; null when nothing is left to check */
  checks?: { head: ReactNode; lane: ReactNode } | null;
  /** the camera rows, showing where the video uses each one (Cuts, an open clip); null: only what is wrong with a camera is said */
  cameraUse?: CameraUse | null;
  /** where the music starts and ends in its file, once known: a camera missing outside it is no problem */
  musicSpan?: { start: number; end: number } | null;
  /** which rows the step lights (lib/stepRows); absent: every row lit */
  rows?: StepRows;
  /** the master time the ruler reads 0:00 at (an open clip's start); 0: the set's own time */
  clockFrom?: number;
  /** false: no songs and sections rows (one clip's own timeline) */
  songRows?: boolean;
  /** drawn over every row under the playhead (the Export step's Start and End handles) */
  overlay?: ReactNode;
  /** the rows' heights, which are folded, and the names column's width (absent: the design's sizes, nothing to drag) */
  sizing?: LaneSizesApi;
  /** the view stopped following the playhead (it was panned away): bring it back and follow again; null while it follows */
  onFollow?: (() => void) | null;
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
export function MasterWave({ span, view, widthPx, dim, grid, gridDim }: WaveProps) {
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
    // the view's two ends are the dependencies (the object is new on every pan)
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

/**
 * While playing with the view left behind (he panned away), a pill at the edge the playhead left through: it points
 * that way, and brings the view back to the playhead and follows it again.
 */
function PlayheadPill({ playhead, view, onFollow }: { playhead: PlayheadStore; view: View; onFollow: () => void }) {
  const { start, end } = view;
  const select = useCallback((t: number) => (t < start ? "left" : t > end ? "right" : null), [start, end]);
  const side = usePlayheadSelect(playhead, select);
  if (!side) return null;
  return (
    <button type="button" className={`btn sm tl-playhead-pill ${side}`} aria-label="Go to the playhead" title="Go to the playhead and follow it" onPointerDown={(e) => e.stopPropagation()} onClick={onFollow}>
      {side === "left" && <Icon name="arrowLeft" size={14} />}
      Playhead
      {side === "right" && <Icon name="arrowRight" size={14} />}
    </button>
  );
}

/** The ruler's slider value follows the playhead without rendering the ruler: written straight to its attributes. */
function usePlayheadAria(ref: RefObject<HTMLElement | null>, playhead: PlayheadStore, playing: boolean, fps: Fps, from: number) {
  useLayoutEffect(() => {
    const write = () => {
      const el = ref.current;
      if (!el) return;
      const t = playhead.get();
      const ariaT = playing ? Math.floor(t) : t;
      const now = String(Math.round(ariaT * 1000) / 1000);
      if (el.getAttribute("aria-valuenow") === now) return;
      el.setAttribute("aria-valuenow", now);
      el.setAttribute("aria-valuetext", signedTimecode(ariaT - from, fps));
    };
    write();
    return playhead.subscribe(write);
  }, [ref, playhead, playing, fps, from]);
}

/** Ruler, master lane and one lane per camera under a shared playhead. Click or drag anywhere on the tracks seeks. */
function Timeline(props: Props) {
  const { projectId, lanes, view, extent, widthPx, onWidth, playhead, playing, fps, masterDuration, master, peaks, selectedCam, onSeek, songMap, songRows = true, room, edit, light = null, checks = null, clockFrom = 0, rows, snap = null, overlay, dragGuide, sizing, onFollow, cameraUse = null, musicSpan = null, masterNote } = props;
  const tracks = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const size = useCanvasSize(tracks);
  const ruler = useRef<HTMLDivElement>(null);
  /** how much of the rows the timeline can show (px); 0: not laid out */
  const [shownH, setShownH] = useState(0);
  const rootSize = useCanvasSize(root);
  useLayoutEffect(() => setShownH(root.current?.clientHeight ?? 0), [rootSize]);
  usePlayheadAria(ruler, playhead, playing, fps, clockFrom);
  const live = useRef(props);
  live.current = props;

  useLayoutEffect(() => {
    if (tracks.current) onWidth(tracks.current.clientWidth);
  }, [size, onWidth]);

  // Zoom needs a modifier (pinch is ctrl + wheel on a trackpad), so a plain wheel still scrolls the rows.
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
        // ⌥ + scroll: every row taller or shorter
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
        // mostly vertical with a little sideways drift: scroll the rows ourselves, without the drift
        e.preventDefault();
        el.scrollTop += dy;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const startDrag = useWindowDrag();
  /** a scrub that snaps is under way: the playhead says what it landed on */
  const [scrubbing, setScrubbing] = useState(false);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("a, .lane-note")) return;
    e.preventDefault(); // no text selection or focus jump while scrubbing
    const el = e.currentTarget;
    el.setPointerCapture?.(e.pointerId);
    const at = (clientX: number) => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, clientX - el.getBoundingClientRect().left));
      const t = xToTime(x, p.view, p.widthPx);
      return snaps ? (p.snap?.at(t, p.view, p.widthPx)?.t ?? t) : t;
    };
    // the ruler snaps from the press; on a row a click goes to its exact point (the cut or the song clicked), and only a drag snaps
    let snaps = !!ruler.current?.contains(e.target as Node);
    if (snaps) setScrubbing(true);
    live.current.onScrub(at(e.clientX), "start");
    const x0 = e.clientX;
    const empty = !(e.target as Element).closest("button, a, [role='button'], .edit-lane");
    let dragged = false;
    const pid = e.pointerId;
    let lastX = x0;
    startDrag({
      move: (ev) => {
        lastX = ev.clientX;
        if (Math.abs(ev.clientX - x0) > CLICK_SLOP_PX) {
          dragged = true;
          snaps = true;
          setScrubbing(true);
        }
        live.current.onScrub(at(ev.clientX), "move");
      },
      pan: (ev, dt) => {
        const p = live.current;
        const by = dragged ? panAtEdge(ev.clientX - el.getBoundingClientRect().left, p.widthPx, p.view, dt) : 0;
        if (by) p.onScrubPan?.(by);
        return by !== 0;
      },
      up: (ev) => {
        lastX = ev.clientX;
        if (empty && !dragged && Math.abs(ev.clientX - x0) <= CLICK_SLOP_PX) live.current.onBackground?.();
      },
      // a cancelled scrub (pointercancel, the window lost focus, the timeline went away) still ends: the clock is let go
      end: () => {
        if (el.hasPointerCapture?.(pid)) el.releasePointerCapture(pid);
        live.current.onScrub(at(lastX), "end");
        setScrubbing(false);
      },
    });
  };

  // ticks and their words count from clockFrom
  const own = { start: view.start - clockFrom, end: view.end - clockFrom };
  const frames = frameTicks(own, widthPx, fps);
  const step = widthPx > 0 && !frames?.labels.length ? tickStep(view.end - view.start, widthPx) : 0;
  const ticks = step ? tickTimes(own, step) : [];
  const small = step ? smallTicks(own, step) : [];
  // a time stands centered over its tick, whole or not at all: moved in at the left end, left out at the right one
  const tick = (t: number, text: string) => {
    const x = timeToX(t, own, widthPx);
    const half = textWidth(text) / 2;
    const atEdge = x < half + TICK_EDGE_PX;
    return (
      <Fragment key={`t${t}`}>
        <span className="tick" style={{ left: `${x}px` }} aria-hidden="true" />
        {x + half <= widthPx && (
          <span className={atEdge ? "tick-time at-edge" : "tick-time"} style={{ left: `${atEdge ? TICK_EDGE_PX : x}px` }}>
            {text}
          </span>
        )}
      </Fragment>
    );
  };
  const guideX = widthPx > 0 && dragGuide != null ? timeToX(dragGuide, view, widthPx) : -1;

  const headW = sizing?.sizes.headW ?? autoHeadW(lanes);
  const cameraIds = useMemo(() => lanes.map((l) => l.camera.id), [lanes]);
  const sizes = sizing?.sizes ?? DEFAULT_SIZES;
  const m0 = musicSpan?.start ?? 0;
  const m1 = musicSpan?.end ?? masterDuration;
  const problems = useMemo(() => (cameraUse ? [] : cameraProblems(lanes, { start: m0, end: m1 })), [cameraUse, lanes, m0, m1]);
  const lineUp = useMemo(() => (cameraUse ? [] : toLineUp(lanes)), [cameraUse, lanes]);
  const wrong = problems.length > 0 || lineUp.length > 0;
  // rows that aren't shown lend their height to the music: the timeline is as tall on every step, so the picture never moves
  // but never so tall that the rows under it leave the timeline
  const others = RULER_PX + rowsShown(sizes, [], !!edit, !!edit?.motion, songRows, !!room).reduce((n, r) => n + rowPx(sizes, r), 0) + (wrong ? PROBLEM_PX : 0) + (light ? LIGHT_PX : 0) + (checks ? CHECK_PX : 0);
  const spare = shownH > 0 ? Math.max(0, shownH - others) : Infinity;
  const lent = cameraUse || isFolded(sizes, "music") ? 0 : Math.max(ROW_PX.min - rowPx(sizes, "music"), Math.min(spare, camerasPx(sizes, cameraIds) - (wrong ? PROBLEM_PX : 0) - (light ? LIGHT_PX : 0)));
  const tools = useMemo<RowTools | null>(() => (sizing ? { ...sizing, cameraIds, lent } : null), [sizing, cameraIds, lent]);
  const group = !!sizing && cameraGroup(cameraIds);
  const camsFolded = group && isFolded(sizing.sizes, CAMERAS);
  const laneStyle = (id: string) => (sizing ? ({ "--lane-h": `var(${rowVar(camRow(id), cameraIds)})` } as CSSProperties) : undefined);
  const style = {
    ...(sizing ? laneVars(sizing.sizes, cameraIds) : null),
    ...(lent ? { "--master-lane-h": `${rowPx(sizes, "music") + lent}px` } : null),
    "--lane-head-w": `${headW}px`,
    // the timeline's own height until the picture's divider is dragged: its rows as designed, whatever they are now
    "--tl-default-h": `${defaultHeight(cameraIds, !!edit, !!edit?.motion, songRows, !!room, sizes.floor) + (checks ? CHECK_PX : 0)}px`,
    ...(checks ? { "--check-h": "var(--check-lane-h)" } : null),
  } as CSSProperties;

  return (
    <RowToolsContext.Provider value={tools}>
    <section ref={root} className="timeline panel" aria-label="Timeline" style={style} data-folded={(sizing && foldedRows(sizing.sizes, !!room).join(" ")) || undefined}>
      <div className="tl-heads">
        <div className="tl-head ruler-head" />
        {checks && (
          <div className="tl-row" data-row="checks">
            {checks.head}
          </div>
        )}
        {songMap && songRows && (
          <div className="tl-row" {...rowAttrs("sections", rows)}>
            {songMap.head}
          </div>
        )}
        <div className="tl-row" {...rowAttrs("music", rows)}>
          <TrackHead row="music" icon="music" name="Music" className="master-head" />
        </div>
        {room && (
          <div className="tl-row" {...rowAttrs("room", rows)}>
            <TrackHead row="room" icon="roomSound" name="Room" title={room.name} className="room-head" />
          </div>
        )}
        {edit && (
          <div className="tl-row" {...rowAttrs("cuts", rows)}>
            {edit.head}
          </div>
        )}
        {edit?.motion && (
          <div className="tl-row" {...rowAttrs("motion", rows)}>
            <MotionLaneHead onRetry={edit.onRetryMotion} />
          </div>
        )}
        {light && (
          <div className="tl-row" {...rowAttrs("light", rows)}>
            {light.head}
          </div>
        )}
        {wrong && (
          <div className="tl-row" data-row="cameras">
            <CameraProblemsHead projectId={projectId} lineUp={lineUp} />
          </div>
        )}
        {cameraUse && lanes.length > 0 && (
          <div className="tl-row tl-cam-heads" {...rowAttrs("cameras", rows)}>
            {group && (
              <div className="tl-head cams-head">
                <FoldButton what="all cameras" folded={camsFolded} onToggle={() => sizing.toggleFold(CAMERAS)} />
                <span className="tl-head-icon" aria-hidden="true">
                  <Icon name="camera" />
                </span>
                <span className="tl-head-name">Cameras</span>
              </div>
            )}
            {!camsFolded && lanes.map((l) => (
              <div key={l.camera.id} style={laneStyle(l.camera.id)}>
                <LaneHead lane={l} projectId={projectId} selected={l.camera.id === selectedCam} chip={edit?.chips?.[l.camera.id] ?? null} headW={headW} />
              </div>
            ))}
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
          ref={ruler}
          className="tl-ruler"
          data-testid="ruler"
          // eslint-disable-next-line jsx-a11y/role-has-required-aria-props -- usePlayheadAria writes its value, without rendering the ruler
          role="slider"
          tabIndex={0}
          aria-label="Playhead"
          aria-valuemin={Math.round(extent.start * 1000) / 1000}
          aria-valuemax={Math.round(extent.end * 1000) / 1000}
        >
          <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
          {[...(frames?.lines ?? []), ...small].map((t) => (
            <span key={`s${t}`} className="tick small" style={{ left: `${timeToX(t, own, widthPx)}px` }} aria-hidden="true" />
          ))}
          {frames?.labels.map((l) => tick(l.t, l.text))}
          {ticks.map((t) => tick(t, tickLabel(t)))}
        </div>
        {/* pinned under the ruler however far the rows are scrolled */}
        <div className="tl-pins">{onFollow && playing && dragGuide == null && <PlayheadPill playhead={playhead} view={view} onFollow={onFollow} />}</div>
        {checks && (
          <div className="tl-row" data-row="checks">
            {checks.lane}
          </div>
        )}
        {songMap && songRows && (
          <div className="tl-row" {...rowAttrs("sections", rows)}>
            {songMap.strip}
          </div>
        )}
        <div className={`tl-master${master === "offline" ? " hatch-offline" : ""}`} data-testid="master-lane" {...rowAttrs("music", rows)}>
          {master === "ok" && (
            <MasterWave span={peaks.span} view={view} widthPx={widthPx} dim={peaks.error} grid={snap ? null : (songMap?.grid ?? null)} gridDim={songMap?.gridDim ?? false} />
          )}
          {songMap?.masterOverlay}
          <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
          {master === "offline" && <span className="lane-note">{masterNote}</span>}
          {master === "unset" && <span className="lane-note">No music yet.</span>}
          {master === "ok" && peaks.error && (
            <span className="lane-note">
              Waveform unavailable.{" "}
              <button type="button" className="btn ghost inline-btn" onClick={peaks.retry}>
                Try again
              </button>
            </span>
          )}
        </div>
        {room && (
          <div className="tl-room" data-testid="room-lane" role="group" aria-label={`Room sound: ${room.name}`} {...rowAttrs("room", rows)}>
            {room.spans.map((s) => (
              <MasterWave key={s.start} span={s} view={view} widthPx={widthPx} dim={false} grid={null} gridDim={false} />
            ))}
            {room.note && (
              <span className="lane-note">
                {room.note}
                {room.retry && (
                  <>
                    {" "}
                    <button type="button" className="btn ghost inline-btn" onClick={room.retry}>
                      Try again
                    </button>
                  </>
                )}
              </span>
            )}
          </div>
        )}
        {edit && (
          <div className="tl-row" {...rowAttrs("cuts", rows)}>
            {edit.lane}
          </div>
        )}
        {edit?.motion && (
          <div className="tl-row" {...rowAttrs("motion", rows)}>
            {edit.motion}
          </div>
        )}
        {light && (
          <div className="tl-row" {...rowAttrs("light", rows)}>
            {light.lane}
          </div>
        )}
        {wrong && (
          <div className="tl-row" data-row="cameras">
            <CameraProblemsRow problems={problems} lineUp={lineUp} view={view} widthPx={widthPx} />
          </div>
        )}
        {cameraUse && lanes.length > 0 && (
          <div className="tl-row tl-cams" {...rowAttrs("cameras", rows)}>
            {group && (
              <div className="tl-cams-line">
                {camsFolded && lanes.map((l) => <UseLine key={l.camera.id} lane={l} shots={cameraUse.shots} color={edit?.chips?.[l.camera.id]?.color} view={view} widthPx={widthPx} />)}
              </div>
            )}
            {!camsFolded && lanes.map((l) => (
              <div key={l.camera.id} style={laneStyle(l.camera.id)}>
                <Lane lane={l} use={cameraUse} color={edit?.chips?.[l.camera.id]?.color} view={view} widthPx={widthPx} folded={!!sizing && isFolded(sizing.sizes, camRow(l.camera.id))} onSeek={onSeek} />
              </div>
            ))}
          </div>
        )}
        {snap && master === "ok" && <SnapGrid grid={snap.data.grid} view={view} widthPx={widthPx} dim={songMap?.gridDim ?? false} songRows={songRows && !!songMap} />}
        {overlay}
        {guideX >= 0 && guideX <= widthPx && (
          <div className={guideX > widthPx - 110 ? "tl-drag-guide to-left" : "tl-drag-guide"} data-testid="drag-guide" style={{ left: `${guideX}px` }} aria-hidden="true">
            <span className="tl-drag-guide-time mono">{signedTimecode(dragGuide ?? 0, fps)}</span>
          </div>
        )}
        <PlayheadLine playhead={playhead} view={view} widthPx={widthPx} playing={playing} landed={scrubbing && snap ? snap.at : null} />
      </div>
    </section>
    </RowToolsContext.Provider>
  );
}

export default memo(Timeline);

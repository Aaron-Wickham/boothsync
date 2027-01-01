/**
 * The picture and the music on Export, which has no timeline: the set's picture with the whole set under it to move
 * through, and each end's stretch of music with the handle that says where the video starts or ends.
 */
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { ExportLimits } from "../api/types";
import type { Edge, FadePlan } from "../lib/exportFades";
import { formatPlace as clock } from "../lib/timecode";
import { usePlayhead, type PlayheadStore } from "../lib/playhead";
import { timeToX, xToTime, type View } from "../lib/timeline";
import { useMasterPeaks } from "../lib/useMasterPeaks";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/Button";
import ExportHandles from "./ExportHandles";
import { MasterWave } from "./Timeline";
import { useWindowDrag } from "./useWindowDrag";

/** The music as a wave is drawn from it: which project's, which file, how long. */
export interface WaveOf {
  projectId: string;
  /** the file, as it is now */
  file: string;
  duration: number;
}

function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  return [box, width] as const;
}

/** seconds of music shown beside the end, and the least shown past it */
const INSIDE_S = 15;
const OUTSIDE_S = 35;

/** What an end's wave shows: past the handle by a little, so it can be dragged further. */
export function edgeView(edge: Edge, p: FadePlan): View {
  const out = Math.max(OUTSIDE_S, (edge === "start" ? p.musicStart - p.start : p.end - p.musicEnd) + 5);
  return edge === "start" ? { start: p.musicStart - out, end: p.musicStart + INSIDE_S } : { start: p.musicEnd - INSIDE_S, end: p.musicEnd + out };
}

export function EdgeWave({ edge, of, plan, limits, onChange }: { edge: Edge; of: WaveOf; plan: FadePlan; limits: ExportLimits; onChange: (edge: Edge, s: number) => void | Promise<unknown> }) {
  const [box, width] = useWidth();
  const { start, end } = edgeView(edge, plan);
  const view = useMemo(() => ({ start, end }), [start, end]);
  const peaks = useMasterPeaks(of.projectId, true, view, of.duration, width, of.file);
  return (
    <div ref={box} className="ends-wave" data-edge={edge}>
      <MasterWave span={peaks.span} view={view} widthPx={width} dim={false} grid={null} gridDim={false} />
      <ExportHandles view={view} widthPx={width} plan={plan} limits={limits} onChange={onChange} only={edge} />
    </div>
  );
}

export interface LiveSet {
  /** the set's picture at the playhead */
  picture: ReactNode;
  playhead: PlayheadStore;
  playing: boolean;
  onToggle: () => void;
  seekTo: (t: number) => void;
}

const STEP_S = 1;

function Line({ playhead, view, width, slider }: { playhead: PlayheadStore; view: View; width: number; slider: RefObject<HTMLDivElement | null> }) {
  const t = usePlayhead(playhead);
  // said on the slider from here, so the wave isn't drawn again on every frame
  useLayoutEffect(() => {
    slider.current?.setAttribute("aria-valuenow", String(Math.round(t)));
    slider.current?.setAttribute("aria-valuetext", clock(t));
  }, [t, slider]);
  return <span className="set-line" style={{ left: `${Math.min(width, Math.max(0, timeToX(t, view, width)))}px` }} aria-hidden="true" />;
}
const Time = ({ playhead }: { playhead: PlayheadStore }) => <span className="t-data">{clock(usePlayhead(playhead))}</span>;

/** The set's picture, with play and the whole set under it: a press or a drag on the wave moves there. */
export function SetPicture({ live, of }: { live: LiveSet; of: WaveOf }) {
  const [box, width] = useWidth();
  const view = useMemo(() => ({ start: 0, end: of.duration || 1 }), [of.duration]);
  const peaks = useMasterPeaks(of.projectId, true, view, of.duration, width, of.file);
  const drag = useWindowDrag();
  const go = (clientX: number) => {
    const left = box.current?.getBoundingClientRect().left ?? 0;
    live.seekTo(Math.min(view.end, Math.max(0, xToTime(clientX - left, view, width || 1))));
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    go(e.clientX);
    drag({ pointerId: e.pointerId, move: (ev) => go(ev.clientX) });
  };
  const onKey = (e: KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    live.seekTo(Math.min(view.end, Math.max(0, live.playhead.get() + d * STEP_S * (e.shiftKey ? 10 : 1))));
  };
  return (
    <div className="set-picture">
      <div className="set-screen">{live.picture}</div>
      <div className="set-move">
        <IconButton label={live.playing ? "Pause" : "Play"} onClick={live.onToggle}>
          <Icon name={live.playing ? "pause" : "play"} />
        </IconButton>
        <div
          ref={box}
          className="set-wave"
          role="slider"
          tabIndex={0}
          aria-label="Place in the set"
          aria-valuemin={0}
          aria-valuemax={Math.round(view.end)}
          aria-valuenow={Math.round(live.playhead.get())}
          aria-valuetext={clock(live.playhead.get())}
          onPointerDown={onDown}
          onKeyDown={onKey}
        >
          <MasterWave span={peaks.span} view={view} widthPx={width} dim={false} grid={null} gridDim={false} />
          <Line playhead={live.playhead} view={view} width={width} slider={box} />
        </div>
        <Time playhead={live.playhead} />
      </div>
    </div>
  );
}

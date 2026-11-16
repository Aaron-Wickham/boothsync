import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Fps } from "../api/types";
import { peakScale, prepare, token } from "../lib/canvas";
import { formatTimecode } from "../lib/timecode";
import { tickLabel, tickStep, tickTimes, timeToX, xToTime, type LaneInfo, type View } from "../lib/timeline";
import type { MasterPeaks } from "../lib/useMasterPeaks";
import { useCanvasSize } from "./CheckPointStrip";
import Lane, { LaneHead } from "./Lane";

export type MasterState = "ok" | "offline" | "unset";

interface Props {
  projectId: string;
  lanes: LaneInfo[];
  view: View;
  widthPx: number;
  onWidth: (px: number) => void;
  t: number;
  fps: Fps;
  masterDuration: number;
  master: MasterState;
  peaks: { span: MasterPeaks | null; error: boolean; retry: () => void };
  selectedCam: string | null;
  /** Pointer seeking: down, each move while dragging, release. */
  onScrub: (masterT: number, phase: "start" | "move" | "end") => void;
  /** ↵ on a coverage block. */
  onSeek: (masterT: number) => void;
  /** Wheel zoom (factor > 1 zooms in) around a master time. */
  onZoomAt: (factor: number, anchorT: number) => void;
  /** Wheel pan, seconds. */
  onPan: (dt: number) => void;
}

/** Vertical wheel: this much zoom per px of delta; a pinch (ctrl + wheel) reports smaller deltas. */
const WHEEL_ZOOM = 0.002;
const PINCH_ZOOM = 0.01;

function MasterWave({ span, view, widthPx }: { span: MasterPeaks | null; view: View; widthPx: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useCanvasSize(box);
  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c || widthPx <= 0) return;
    const p = prepare(c, widthPx, el.clientHeight);
    if (!p || !span || span.peaks.length < 2) return;
    const { ctx, h } = p;
    const mid = h / 2;
    const n = span.peaks.length / 2;
    const k = peakScale(span.peaks);
    // the last fetched span, mapped into the current view: stretched while new peaks load, never blanked
    const x0 = timeToX(span.start, view, widthPx);
    const bw = (timeToX(span.end, view, widthPx) - x0) / n;
    ctx.fillStyle = token(el, "--wave-master");
    for (let i = 0; i < n; i++) {
      const x = x0 + i * bw;
      if (x + bw < 0 || x > widthPx) continue;
      const top = mid - (span.peaks[2 * i + 1] / k) * (mid - 2);
      const bot = mid - (span.peaks[2 * i] / k) * (mid - 2);
      ctx.fillRect(x, top, Math.max(1, bw), Math.max(1, bot - top));
    }
  }, [span, view.start, view.end, widthPx, size]);
  return (
    <div ref={box} className="tl-wave">
      <canvas ref={canvas} aria-hidden="true" />
    </div>
  );
}

/** Ruler, master lane and one lane per camera under a shared playhead. Click or drag anywhere on the tracks seeks. */
export default function Timeline(props: Props) {
  const { projectId, lanes, view, widthPx, onWidth, t, fps, masterDuration, master, peaks, selectedCam, onSeek } = props;
  const tracks = useRef<HTMLDivElement>(null);
  const size = useCanvasSize(tracks);
  const live = useRef(props);
  live.current = props;

  useLayoutEffect(() => {
    if (tracks.current) onWidth(tracks.current.clientWidth);
  }, [size, onWidth]);

  // Non-passive, so the page doesn't scroll while he zooms.
  useEffect(() => {
    const el = tracks.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const p = live.current;
      if (p.widthPx <= 0) return;
      e.preventDefault();
      const secPerPx = (p.view.end - p.view.start) / p.widthPx;
      const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (horizontal) {
        p.onPan((e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * secPerPx);
        return;
      }
      const x = e.clientX - el.getBoundingClientRect().left;
      p.onZoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? PINCH_ZOOM : WHEEL_ZOOM)), xToTime(x, p.view, p.widthPx));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("a, .lane-note")) return;
    const el = e.currentTarget;
    const at = (clientX: number) => {
      const p = live.current;
      const x = Math.min(p.widthPx, Math.max(0, clientX - el.getBoundingClientRect().left));
      return xToTime(x, p.view, p.widthPx);
    };
    live.current.onScrub(at(e.clientX), "start");
    const move = (ev: PointerEvent) => live.current.onScrub(at(ev.clientX), "move");
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      live.current.onScrub(at(ev.clientX), "end");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const step = widthPx > 0 ? tickStep(view.end - view.start, widthPx) : 0;
  const ticks = step ? tickTimes(view, step) : [];
  const phX = widthPx > 0 ? timeToX(t, view, widthPx) : -1;
  const tc = formatTimecode(t, fps);

  return (
    <section className="timeline panel" aria-label="Timeline">
      <div className="tl-heads">
        <div className="tl-head ruler-head" />
        <div className="tl-head master-head strong">Master</div>
        {lanes.map((l) => (
          <LaneHead key={l.camera.id} lane={l} selected={l.camera.id === selectedCam} />
        ))}
      </div>
      <div ref={tracks} className="tl-tracks" data-testid="tracks" onPointerDown={onPointerDown}>
        <div
          className="tl-ruler"
          data-testid="ruler"
          role="slider"
          tabIndex={0}
          aria-label="Playhead"
          aria-valuemin={0}
          aria-valuemax={Math.round(masterDuration * 1000) / 1000}
          aria-valuenow={Math.round(t * 1000) / 1000}
          aria-valuetext={tc}
        >
          {ticks.map((s) => (
            <span key={s} className="tick mono" style={{ left: `${timeToX(s, view, widthPx)}px` }}>
              {tickLabel(s)}
            </span>
          ))}
        </div>
        <div className={`tl-master${master === "offline" ? " hatch-offline" : ""}`} data-testid="master-lane">
          {master === "ok" && <MasterWave span={peaks.span} view={view} widthPx={widthPx} />}
          {master === "offline" && <span className="lane-note">Master audio is offline.</span>}
          {master === "unset" && <span className="lane-note">No master audio yet.</span>}
          {master === "ok" && peaks.error && (
            <span className="lane-note">
              Waveform unavailable.{" "}
              <button type="button" className="btn ghost inline-btn" onClick={peaks.retry}>
                Retry
              </button>
            </span>
          )}
        </div>
        {lanes.map((l) => (
          <Lane key={l.camera.id} lane={l} projectId={projectId} view={view} widthPx={widthPx} selected={l.camera.id === selectedCam} onSeek={onSeek} />
        ))}
        {phX >= 0 && phX <= widthPx && <div className="tl-playhead" style={{ left: `${phX}px` }} aria-hidden="true" />}
      </div>
    </section>
  );
}

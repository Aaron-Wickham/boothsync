import { Fragment, useLayoutEffect, type RefObject } from "react";
import type { Fps } from "../api/types";
import type { PlayheadStore } from "../lib/playhead";
import { textWidth } from "../lib/songMap";
import { frameTicks, signedTimecode, smallTicks, tickLabel, tickStep, tickTimes, timeToX, type View } from "../lib/timeline";

const TICK_EDGE_PX = 4;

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

interface Props {
  ref: RefObject<HTMLDivElement | null>;
  view: View;
  extent: View;
  widthPx: number;
  playhead: PlayheadStore;
  playing: boolean;
  fps: Fps;
  masterDuration: number;
  /** what reads 0:00 */
  clockFrom?: number;
}

/** The times over a timeline's rows, and its playhead as a slider. */
export function TimelineRuler({ ref, view, extent, widthPx, playhead, playing, fps, masterDuration, clockFrom = 0 }: Props) {
  usePlayheadAria(ref, playhead, playing, fps, clockFrom);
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
  return (
    <div
      ref={ref}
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
  );
}

import { useEdgeDrag } from "../lib/edgeDrag";
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ExportLimits } from "../api/types";
import { fadeRamps, handleChip, handleLabel, moveBy, secondsFromTime, type Edge, type FadePlan, type Span } from "../lib/exportFades";
import { timeToX, xToTime, type View } from "../lib/timeline";
import { topLayerOpen } from "../ui/layers";
import { useWindowDrag } from "./useWindowDrag";

interface Props {
  view: View;
  widthPx: number;
  /** S, E, the music and the fade lengths (lib/exportFades fadePlan) */
  plan: FadePlan;
  limits: ExportLimits;
  /** whole seconds before (Start) or after (End) the music: once per drag, once per key press */
  onChange: (edge: Edge, s: number) => void | Promise<unknown>;
  /** a key moved a handle out of the view: bring master time `t` into view (the handle keeps focus) */
  onReveal?: (t: number) => void;
  /** one end alone (Export shows each on a wave of its own) */
  only?: Edge;
}

const EDGES: Edge[] = ["start", "end"];

/**
 * Export's Start and End handles over a stretch of the music: greyed outside them, the fades as
 * soft ramps inside, a line where the music starts and ends. Text-coloured, never accent (the playhead
 * and the Export button are). A handle drags in whole seconds from the music, within the limits;
 * focused, ← → move it a second and ⇧ five.
 */
/** The chip sits centred under its handle; near an edge of the lane it moves to the handle's inner side, so it never hangs off. */
export function chipSide(px: number, text: string, widthPx: number): "" | " to-left" | " to-right" {
  const half = (text.length * 7 + 16) / 2; // ~7 px a character at --fs-xs, plus padding
  if (px + half > widthPx) return " to-left";
  if (px - half < 0) return " to-right";
  return "";
}

/** How far a handle at `px` moves in so its grip is never cut at the timeline's edge. */
export const gripShift = (px: number, widthPx: number) => Math.min(Math.max(px, GRIP_HALF), widthPx - GRIP_HALF) - px;
const GRIP_HALF = 6;

export default function ExportHandles({ view, widthPx, plan, limits, onChange, onReveal, only }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // a zoom or a scroll during a drag: the pointer is read on the scale shown now
  const scale = useRef({ view, widthPx });
  scale.current = { view, widthPx };
  // a value the engine hasn't answered yet (keys) or a drag in progress, per edge
  const [local, setLocal] = useState<Partial<Record<Edge, number>>>({});
  const report = useEdgeDrag();
  const asked = useRef<Record<Edge, number>>({ start: 0, end: 0 });
  const startDrag = useWindowDrag();
  if (widthPx <= 0) return null;

  const fromMusic: Record<Edge, number> = {
    start: local.start ?? Math.round(plan.musicStart - plan.start),
    end: local.end ?? Math.round(plan.end - plan.musicEnd),
  };
  const timeOf = (edge: Edge) => (edge === "start" ? plan.musicStart - fromMusic.start : plan.musicEnd + fromMusic.end);
  const x = (t: number) => timeToX(t, view, widthPx);
  const on = (px: number) => px >= 0 && px <= widthPx;
  const xS = x(timeOf("start"));
  const xE = x(timeOf("end"));

  const send = (edge: Edge, s: number) => {
    const n = ++asked.current[edge];
    setLocal((l) => ({ ...l, [edge]: s }));
    const settle = () => {
      if (asked.current[edge] !== n) return;
      setLocal((l) => {
        const next = { ...l };
        delete next[edge];
        return next;
      });
    };
    Promise.resolve(onChange(edge, s)).then(settle, settle);
  };

  const onKey = (edge: Edge) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.metaKey || e.ctrlKey || e.altKey || topLayerOpen()) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's own ← → step the playhead a frame
    const now = fromMusic[edge];
    const next = moveBy(edge, now, (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 5 : 1), limits);
    if (next === now) return;
    send(edge, next);
    // in the same update as the move, so the focused handle never leaves the screen (and focus with it)
    const t = edge === "start" ? plan.musicStart - next : plan.musicEnd + next;
    if (!on(x(t))) onReveal?.(t);
  };

  const onDown = (edge: Edge) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // a handle drag is not a scrub
    e.preventDefault();
    e.currentTarget.focus();
    const was = fromMusic[edge];
    let at = was;
    const toS = (clientX: number) => {
      const left = box.current?.getBoundingClientRect().left ?? 0;
      return secondsFromTime(edge, xToTime(clientX - left, scale.current.view, scale.current.widthPx), plan, limits);
    };
    const tAt = (s: number) => (edge === "start" ? plan.musicStart - s : plan.musicEnd + s);
    report(tAt(was));
    startDrag({
      pointerId: e.pointerId,
      move: (ev) => {
        at = toS(ev.clientX);
        setLocal((l) => ({ ...l, [edge]: at }));
        report(tAt(at));
      },
      up: (ev) => void (at = toS(ev.clientX)),
      end: (cancelled) => {
        report(null, cancelled);
        if (!cancelled && at !== was) send(edge, at);
        else
          setLocal((l) => {
            const next = { ...l };
            delete next[edge];
            return next;
          });
      },
    });
  };

  const span = ([a, b]: Span, cls: string, key: string) => {
    const x0 = Math.max(0, x(a));
    const x1 = Math.min(widthPx, x(b));
    return x1 > x0 ? <span key={key} className={`export-ramp ${cls}`} style={{ left: `${x0}px`, width: `${x1 - x0}px` }} /> : null;
  };
  // drawn from the handles as shown (a drag moves its picture ramp along)
  const ramps = fadeRamps({ ...plan, start: timeOf("start"), end: timeOf("end") });

  return (
    <div ref={box} className="export-handles" data-testid="export-handles">
      {/* the Export tour's first mark: the Start handle, or the edge of the view it is beyond */}
      <span className="export-tour-mark" style={{ left: `${Math.min(widthPx, Math.max(0, xS))}px` }} aria-hidden="true" />
      {xS > 0 && <span className="export-outside" style={{ left: 0, width: `${Math.min(widthPx, xS)}px` }} aria-hidden="true" />}
      {xE < widthPx && <span className="export-outside" style={{ left: `${Math.max(0, xE)}px`, width: `${widthPx - Math.max(0, xE)}px` }} aria-hidden="true" />}
      <div aria-hidden="true">
        {span(ramps.picture[0], "picture in", "pi")}
        {span(ramps.picture[1], "picture out", "po")}
        {span(ramps.master[0], "cross in", "ci")}
        {span(ramps.master[1], "cross out", "co")}
        {on(x(plan.musicStart)) && <span className="export-music" style={{ left: `${x(plan.musicStart)}px` }} />}
        {on(x(plan.musicEnd)) && <span className="export-music end" style={{ left: `${x(plan.musicEnd)}px` }} />}
      </div>
      {/* the words sit up in the ruler, so they never cover a song or section name */}
      <div className="export-flags" aria-hidden="true">
        {on(x(plan.musicStart)) && (
          <span className="export-music-label" style={{ left: `${x(plan.musicStart)}px` }}>
            Music starts
          </span>
        )}
        {on(x(plan.musicEnd)) && (
          <span className="export-music-label end" style={{ left: `${x(plan.musicEnd)}px` }}>
            Music ends
          </span>
        )}
      </div>
      {(only ? [only] : EDGES).map((edge) => {
        const px = edge === "start" ? xS : xE;
        if (!on(px)) return null;
        return (
          <div key={edge} className={`export-edge ${edge}`} style={{ left: `${px}px` }}>
            <button
              type="button"
              className="export-handle"
              aria-label={handleLabel(edge, fromMusic[edge])}
              title={edge === "start" ? "Drag to set where the video starts" : "Drag to set where the video ends"}
              style={{ marginLeft: `${gripShift(px, widthPx)}px` }}
              onPointerDown={onDown(edge)}
              onKeyDown={onKey(edge)}
            >
              <span className="handle-grip" aria-hidden="true" />
            </button>
            <span className={`export-chip${chipSide(px, handleChip(edge, fromMusic[edge]), widthPx)}`} aria-hidden="true">
              {handleChip(edge, fromMusic[edge])}
            </span>
          </div>
        );
      })}
    </div>
  );
}

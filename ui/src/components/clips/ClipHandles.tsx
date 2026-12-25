/**
 * One clip open (spec §5.2): its Start and End handles over every row under the ruler, greyed outside
 * them, and each drop inside labelled with where it lands ("Drop at 0:03"). The Export step's handles
 * are the pattern (ExportHandles): text-coloured, never accent. A drag snaps to beats (⇧: whole bars);
 * focused, ← → move a handle one beat and ⇧ one bar. Each move is one `set_span` (one undo step).
 */
import { useEdgeDrag } from "../../lib/edgeDrag";
import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { barsBetween, BEATS_PER_BAR, dragHandle, dropAtLabel, lengthLabel, moveHandle, type ClipEdge, type ClipSpanTimes, type Stopped } from "../../lib/clipHandles";
import { timeToX, xToTime, type View } from "../../lib/timeline";
import { topLayerOpen } from "../../ui/layers";
import { gripShift } from "../ExportHandles";

interface Props {
  view: View;
  widthPx: number;
  span: ClipSpanTimes;
  beats: number[];
  /** the bars' first beats: a ⇧ drag snaps to these */
  downbeats: number[];
  /** visible drops inside the clip */
  drops: number[];
  /** the new span, once per drag and once per key press; a handle held at 15 or 60 s says so with `stopped` */
  onChange: (next: ClipSpanTimes, stopped: Stopped) => void | Promise<unknown>;
  /** a key moved a handle out of the view: bring time `t` into view (the handle keeps focus) */
  onReveal?: (t: number) => void;
}

/** how far before the end the last frame is looked at: inside it at 24 to 60 fps */
const LAST_FRAME_S = 0.01;
const EDGES: ClipEdge[] = ["start", "end"];
const LABEL: Record<ClipEdge, string> = {
  start: "Start of the clip. Arrow keys move it one beat, Shift one bar.",
  end: "End of the clip. Arrow keys move it one beat, Shift one bar.",
};

export default function ClipHandles({ view, widthPx, span: shown, beats, downbeats, drops, onChange, onReveal }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // a drag in progress, or a move the engine hasn't answered yet
  const [local, setLocal] = useState<ClipSpanTimes | null>(null);
  const report = useEdgeDrag();
  const asked = useRef(0);
  if (widthPx <= 0) return null;

  const span = local ?? shown;
  const x = (t: number) => timeToX(t, view, widthPx);
  const on = (px: number) => px >= 0 && px <= widthPx;
  const xS = x(span.start);
  const xE = x(span.end);
  const length = lengthLabel(span.end - span.start, barsBetween(beats, span.start, span.end));

  const send = (next: ClipSpanTimes, stopped: Stopped) => {
    const n = ++asked.current;
    const moved = Math.abs(next.start - shown.start) > 1e-6 || Math.abs(next.end - shown.end) > 1e-6;
    if (moved) setLocal(next);
    const settle = () => asked.current === n && setLocal(null);
    Promise.resolve(onChange(next, stopped)).then(settle, settle);
  };

  const onKey = (edge: ClipEdge) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.metaKey || e.ctrlKey || e.altKey || topLayerOpen()) return;
    e.preventDefault();
    e.stopPropagation(); // the timeline's own ← → step the playhead a frame
    const r = moveHandle(edge, span, beats, (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? BEATS_PER_BAR : 1));
    const next = { start: r.start, end: r.end };
    send(next, r.stopped);
    const t = edge === "start" ? next.start : next.end;
    if (!on(x(t))) onReveal?.(t);
  };

  const onDown = (edge: ClipEdge) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation(); // a handle drag is not a scrub
    e.preventDefault();
    e.currentTarget.focus();
    const was = span;
    let at: ReturnType<typeof dragHandle> = { ...was, stopped: null };
    const toSpan = (ev: PointerEvent) => {
      const left = box.current?.getBoundingClientRect().left ?? 0;
      return dragHandle(edge, was, ev.shiftKey && downbeats.length ? downbeats : beats, xToTime(ev.clientX - left, view, widthPx));
    };
    // the picture shows the clip's first frame, or its last: at the end itself the clip is over
    const frameAt = (s: ClipSpanTimes) => (edge === "start" ? s.start : s.end - LAST_FRAME_S);
    report(frameAt(was));
    const move = (ev: PointerEvent) => {
      at = toSpan(ev);
      setLocal({ start: at.start, end: at.end });
      report(frameAt(at));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      report(null);
      if (ev.type === "pointerup") at = toSpan(ev);
      if (ev.type === "pointerup" && (at.start !== was.start || at.end !== was.end || at.stopped)) send({ start: at.start, end: at.end }, at.stopped);
      else setLocal(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  return (
    <div ref={box} className="export-handles clip-handles" data-testid="clip-handles">
      {xS > 0 && <span className="export-outside" style={{ left: 0, width: `${Math.min(widthPx, xS)}px` }} aria-hidden="true" />}
      {xE < widthPx && <span className="export-outside" style={{ left: `${Math.max(0, xE)}px`, width: `${widthPx - Math.max(0, xE)}px` }} aria-hidden="true" />}
      {drops
        .filter((d) => d >= span.start - 1e-6 && d < span.end && on(x(d)))
        .map((d) => (
          <span key={d} className="clip-drop-label" style={{ left: `${x(d)}px` }}>
            {dropAtLabel(d, span.start)}
          </span>
        ))}
      {EDGES.map((edge) => {
        const px = edge === "start" ? xS : xE;
        if (!on(px)) return null;
        return (
          <div key={edge} className={`export-edge ${edge}`} style={{ left: `${px}px` }}>
            <button type="button" className="export-handle" style={{ marginLeft: `${gripShift(px, widthPx)}px` }} aria-label={LABEL[edge]} onPointerDown={onDown(edge)} onKeyDown={onKey(edge)}>
              <span className="handle-grip" aria-hidden="true" />
            </button>
            <span className={`export-chip clip-chip ${edge}`} aria-hidden="true">
              {edge === "start" ? "Start" : `End · ${length}`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

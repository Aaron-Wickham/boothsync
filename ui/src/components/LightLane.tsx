/**
 * The Light row on the Colour step: where the room's light changes for good (engine light_changes.py), and Auto grade
 * graded each stretch by itself. It is there only with two stretches or more. A change is dragged, or moved with the
 * arrow keys; a stretch can be joined with the one before it.
 */
import { memo, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { LightSpan } from "../api/types";
import type { EdgeDragReport } from "../lib/edgeDrag";
import { fmtTime, textWidth } from "../lib/songMap";
import { timeToX, xToTime, type View } from "../lib/timeline";
import { IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { TrackHead } from "./TrackHead";
import { useWindowDrag } from "./useWindowDrag";

/** A stretch is never shorter (engine auto_colour.NEAREST_S). */
const NEAREST_S = 5;
const PAD = 8;
const JOIN_W = 28;
const MOVED_PX = 2;
/** the arrow keys save once, when they have been still this long (as a slider's) */
const SETTLE_MS = 400;

export const LightLaneHead = () => <TrackHead icon="light" name="Light" className="light-head" />;

export interface LightLaneProps {
  lights: LightSpan[];
  view: View;
  widthPx: number;
  /** the end of the last cut */
  end: number;
  /** a change is on its way, or nothing can be changed now */
  disabled: boolean;
  /** `to`: null joins the stretch with the one before it */
  onMove: (start: number, to: number | null) => Promise<unknown>;
  /** an edge being dragged is here; null: let go */
  onEdgeDrag: EdgeDragReport;
}

function LightLane({ lights, view, widthPx, end, disabled, onMove, onEdgeDrag }: LightLaneProps) {
  const lane = useRef<HTMLDivElement>(null);
  const startDrag = useWindowDrag();
  // an edge being moved, or let go and not back from the engine yet
  const [moved, setMoved] = useState<{ start: number; to: number } | null>(null);
  useEffect(() => setMoved(null), [lights]);
  /** arrow presses not saved yet */
  const byKey = useRef<{ timer: number; save: () => void } | null>(null);
  const settle = () => {
    const k = byKey.current;
    byKey.current = null;
    if (!k) return;
    clearTimeout(k.timer);
    k.save();
  };
  const settleNow = useRef(settle);
  settleNow.current = settle;
  useEffect(() => () => settleNow.current(), []); // the row goes: what was moved is saved
  if (lights.length < 2) return null;

  const at = (i: number) => (i === 0 ? -Infinity : i === lights.length ? Infinity : moved?.start === lights[i].start ? moved.to : lights[i].start);
  const held = (i: number, t: number) => {
    const low = lights[i - 1].start + NEAREST_S;
    const high = (i + 1 < lights.length ? lights[i + 1].start : end) - NEAREST_S;
    return Math.max(low, Math.min(Math.max(low, high), t));
  };
  const save = (start: number, to: number) => {
    if (to === start) return setMoved(null);
    setMoved({ start, to });
    void onMove(start, to).finally(() => setMoved(null));
  };
  const drag = (i: number) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.stopPropagation(); // never a scrub
    if (disabled || e.button !== 0) return;
    settle();
    const { start } = lights[i];
    const x0 = e.clientX;
    let to: number | null = null;
    startDrag({
      pointerId: e.pointerId,
      move: (ev) => {
        const box = lane.current?.getBoundingClientRect();
        if (!box || (to === null && Math.abs(ev.clientX - x0) < MOVED_PX)) return;
        to = held(i, xToTime(ev.clientX - box.left, view, widthPx));
        setMoved({ start, to });
        onEdgeDrag(to);
      },
      up: () => to !== null && save(start, to),
      cancel: () => setMoved(null),
      end: (cancelled) => to !== null && onEdgeDrag(null, cancelled),
    });
  };
  const keys = (i: number) => (e: KeyboardEvent) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (e.altKey || e.metaKey || e.ctrlKey || (!by && e.key !== "Backspace" && e.key !== "Delete")) return;
    // the edge takes them, waiting or not: the playhead does not step behind it
    e.preventDefault();
    e.stopPropagation();
    if (disabled) return;
    const { start } = lights[i];
    if (byKey.current) clearTimeout(byKey.current.timer);
    byKey.current = null;
    if (!by) return void onMove(start, null);
    const to = held(i, at(i) + by * (e.shiftKey ? 10 : 1));
    setMoved({ start, to });
    byKey.current = { timer: window.setTimeout(settle, SETTLE_MS), save: () => save(start, to) };
  };

  return (
    <div ref={lane} className="light-lane" role="group" aria-label="Light" data-testid="light-lane">
      {lights.map((l, i) => {
        const x0 = i === 0 ? 0 : timeToX(at(i), view, widthPx);
        const x1 = i + 1 === lights.length ? widthPx : timeToX(at(i + 1), view, widthPx);
        const left = Math.max(0, x0);
        const width = Math.min(widthPx, x1) - left;
        const name = `Light ${i + 1}`;
        const named = width >= textWidth(name, 12) + 2 * PAD;
        const joins = i > 0 && x0 >= 0 && width >= textWidth(name, 12) + 2 * PAD + JOIN_W;
        return (
          <span key={i}>
            {width > 0 && (
              <span className="light-stretch" data-other={i % 2 === 1 || undefined} style={{ left: `${left}px`, width: `${width}px` }}>
                {named && <span className="light-name">{name}</span>}
                {joins && (
                  <IconButton label={`Join with Light ${i}`} className="light-join" disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={() => void onMove(l.start, null)}>
                    <Icon name="merge" size={14} />
                  </IconButton>
                )}
              </span>
            )}
            {i > 0 && x0 >= 0 && x0 <= widthPx && (
              <button
                type="button"
                className={`light-edge${moved?.start === l.start ? " dragging" : ""}`}
                style={{ left: `${x0}px` }}
                aria-label={`The light changes at ${fmtTime(at(i))}. Arrow keys move it, Delete joins the two.`}
                title={`The light changes at ${fmtTime(at(i))}`}
                aria-disabled={disabled || undefined}
                onPointerDown={drag(i)}
                onKeyDown={keys(i)}
                onBlur={settle}
              />
            )}
          </span>
        );
      })}
    </div>
  );
}

export default memo(LightLane);

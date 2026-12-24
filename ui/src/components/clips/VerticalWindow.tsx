/**
 * The vertical monitor over the on-air tile with a clip open (spec §5.2–5.3, mockups P6ClipFraming and
 * P6ClipFollow): the 16:9 picture dimmed around the lit 9:16 window that Premiere gets, the person being
 * followed, the phone-buttons guide, and a left / right drag that moves the window (sent on release).
 * Positions come from lib/useVerticalMonitor; nothing here is accent.
 */
import { useRef, useState } from "react";
import type { MonitorView } from "../../lib/useVerticalMonitor";
import { NOBODY_TEXT } from "../../lib/useVerticalMonitor";
import { PHONE_BOTTOM, PHONE_TOP } from "../../lib/verticalWindow";

export const PREMIERE_CHIP = "9:16";

interface Props {
  view: MonitorView;
  /** Show phone buttons (F): the top 14% and bottom 20% of the frame */
  phone: boolean;
  /** the x a drag starts from (the target's framing) */
  startX: number;
  /** x after moving the picture by dx of the tile's width */
  xAfterDrag: (fromX: number, dx: number) => number;
  onPreview: (x: number | null) => void;
  onCommit: (x: number) => void;
  /** why framing can't change now; the drag is off */
  blocked: string | null;
}

const pct = (f: number) => `${f * 100}%`;

/** ← → move the window this share of the picture */
const KEY_STEP = 0.05;

export function VerticalWindow({ view, phone, startX, xAfterDrag, onPreview, onCommit, blocked }: Props) {
  const { window: w, followed, holding, dragNote } = view;
  const drag = useRef<{ id: number; x0: number; width: number; from: number; x: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const end = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (commit && d.x !== d.from) onCommit(d.x);
    else onPreview(null);
  };

  return (
    <div
      className={`vertical-window${dragging ? " dragging" : ""}${blocked ? " off" : ""}`}
      data-testid="vertical-window"
      // the wider dimmed side: the camera's name sits there, clear of the window
      data-room={w.left > 1 - w.left - w.width ? "left" : "right"}
      role="img"
      aria-label={`${PREMIERE_CHIP}. ${blocked ?? dragNote}`}
      aria-keyshortcuts="ArrowLeft ArrowRight"
      // the window moves with ← → too (a twentieth of the picture), so framing needs no buttons
      tabIndex={blocked ? -1 : 0}
      onKeyDown={(e) => {
        if (blocked || e.altKey || e.metaKey || e.ctrlKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        e.stopPropagation();
        const x = xAfterDrag(startX, (e.key === "ArrowRight" ? 1 : -1) * KEY_STEP);
        if (x !== startX) onCommit(x);
      }}
      onPointerDown={(e) => {
        if (blocked || e.button !== 0) return;
        const r = e.currentTarget.getBoundingClientRect();
        drag.current = { id: e.pointerId, x0: e.clientX, width: r.width || 1, from: startX, x: startX };
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        d.x = xAfterDrag(d.from, (e.clientX - d.x0) / d.width);
        onPreview(d.x);
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(false)}
    >
      <div className="vw-dim" style={{ left: 0, width: pct(Math.max(0, w.left)) }} />
      <div className="vw-dim" style={{ left: pct(w.left + w.width), right: 0 }} />
      <div className="vw-window" data-testid="vw-window" style={{ left: pct(w.left), width: pct(w.width) }}>
        <span className="vw-chip vw-premiere mono">{PREMIERE_CHIP}</span>
        {phone && (
          <>
            <span className="vw-phone top" data-testid="vw-phone-top" style={{ height: pct(PHONE_TOP) }} />
            <span className="vw-phone bottom" data-testid="vw-phone-bottom" style={{ height: pct(PHONE_BOTTOM) }} />
          </>
        )}
      </div>
      {followed && (
        <div className="vw-followed" data-testid="vw-followed" style={{ left: pct(followed.left), width: pct(followed.width), height: pct(followed.height) }}>
          {/* the tag stays inside the picture: on the right half it hangs from the box's right edge, and a box
              that runs past the picture's edge pulls its tag back in by as much */}
          <span
            className="vw-chip vw-following"
            style={
              followed.left + followed.width / 2 > 0.5
                ? { left: "auto", right: pct(Math.max(0, followed.left + followed.width - 1) / followed.width) }
                : { left: pct(Math.max(0, -followed.left) / followed.width) }
            }
          >
            Following
          </span>
        </div>
      )}
      {holding && <span className="vw-chip vw-holding" role="status">{NOBODY_TEXT}</span>}
      {dragging && <span className="vw-chip vw-tip">{`Drag ${view.dragTip}`}</span>}
    </div>
  );
}

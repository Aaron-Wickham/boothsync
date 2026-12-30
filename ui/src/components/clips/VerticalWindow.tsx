/**
 * The upright picture of an open clip: the 16:9 picture under it is cut down to the clip's window, 9:16 or its other shape (styles/clips.css,
 * by the two numbers set here), so only what the clip shows is seen. A left / right drag moves the window (sent on
 * release); while it lasts, and while the DJ is being picked, the whole picture shows, dimmed around the window.
 * Positions come from lib/useVerticalMonitor; nothing here is accent.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MonitorView, PersonSpot } from "../../lib/useVerticalMonitor";
import { NOBODY_TEXT } from "../../lib/useVerticalMonitor";
import { PHONE_BOTTOM, PHONE_TOP } from "../../lib/verticalWindow";
import { useWindowDrag } from "../useWindowDrag";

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
  /** "This is the DJ": the next click on the picture picks them (no dragging meanwhile) */
  picking?: boolean;
  onPick?: (at: { x: number; y: number }) => void;
  onPickEnd?: () => void;
}

export const PICK_TIP = "Click the DJ";
/** the click was on two people who overlap */
export const EITHER_TIP = "Which one is the DJ?";

const pct = (f: number) => `${f * 100}%`;

const spot = (p: PersonSpot) => ({ left: pct(p.left), top: pct(p.top), width: pct(p.width), height: pct(p.height) });

/** ← → move the window this share of the picture */
const KEY_STEP = 0.05;

export function VerticalWindow({ view, phone, startX, xAfterDrag, onPreview, onCommit, blocked, picking = false, onPick, onPickEnd }: Props) {
  const { window: w, followed, holding, dragNote } = view;
  const startDrag = useWindowDrag();
  const live = useRef({ xAfterDrag, onPreview, onCommit });
  live.current = { xAfterDrag, onPreview, onCommit };
  const [dragging, setDragging] = useState(false);

  // the picture box is cut to the window: where it starts and how wide it is, as shares of the whole picture
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const picture = box.current?.closest<HTMLElement>(".video-grid");
    if (!picture) return;
    picture.style.setProperty("--crop-w", String(w.width));
    // held while dragging: the picture stays put and the window moves over it
    if (!dragging) picture.style.setProperty("--crop-l", String(w.left));
    picture.dataset.crop = picking ? "whole" : dragging ? "drag" : "on";
  }, [w.left, w.width, dragging, picking]);

  // the two a click could be on, kept while the same people are there
  const [asked, setAsked] = useState<{ who: number[]; of: string } | null>(null);
  const everyone = view.people.map((p) => `${p.at.x},${p.at.y}`).join(" ");
  const either = picking && asked?.of === everyone ? asked.who.map((i) => view.people[i]) : null;
  useEffect(() => {
    if (!picking) setAsked(null);
  }, [picking]);

  if (picking) {
    // the smaller one's box lies on top: anywhere on it is them, the rest of the bigger one is the other
    const smaller = either && (either[0].width * either[0].height < either[1].width * either[1].height ? 0 : 1);
    const tip = either ? EITHER_TIP : PICK_TIP;
    return (
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a click on someone the look missed; everyone it found is a button
      <div
        ref={box}
        className="vertical-window picking"
        data-testid="vertical-window"
        data-room={w.left > 1 - w.left - w.width ? "left" : "right"}
        role="group"
        aria-label={tip}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          if (either) setAsked(null);
          else onPickEnd?.();
        }}
        // someone the look missed can be clicked too: the point counts, not only the boxes
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const at = view.pointAt((e.clientX - r.left) / (r.width || 1), (e.clientY - r.top) / (r.height || 1));
          if (!at) return;
          const who = view.whoAt(at);
          if (who.length > 1) setAsked({ who: who.map((p) => view.people.indexOf(p)).sort((p, q) => p - q), of: everyone });
          else onPick?.(at);
        }}
      >
        {either && either.map((p, i) => (
          <button
            key={`either-${i}`}
            type="button"
            className="vw-person"
            aria-label={i === 0 ? "The one on the left" : "The one on the right"}
            autoFocus={i === 0}
            style={{ ...spot(p), zIndex: i === smaller ? 1 : 0 }}
            onClick={(e) => {
              e.stopPropagation();
              onPick?.(p.at);
            }}
          />
        ))}
        {!either && view.people.map((p, i) => (
          <button
            key={i}
            type="button"
            className="vw-person"
            aria-label={`Person ${i + 1} of ${view.people.length}, from the left`}
            autoFocus={i === 0}
            style={spot(p)}
            onClick={(e) => {
              if (e.detail !== 0) return; // the mouse: the picture takes the point clicked (boxes overlap)
              e.stopPropagation();
              onPick?.(p.at);
            }}
          />
        ))}
        <span className="vw-chip vw-tip vw-pick-tip" role="status">{tip}</span>
      </div>
    );
  }

  return (
    <>
      <div
        ref={box}
        className={`vertical-window${dragging ? " dragging" : ""}${blocked ? " off" : ""}`}
        data-testid="vertical-window"
        // the wider dimmed side: the camera's name sits there, clear of the window
        data-room={w.left > 1 - w.left - w.width ? "left" : "right"}
        role="slider"
        aria-label={`${view.shape}. ${blocked ?? dragNote}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(startX * 100)}
        aria-valuetext={`${Math.round(startX * 100)}% across`}
        aria-disabled={!!blocked || undefined}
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
          const width = e.currentTarget.getBoundingClientRect().width || 1;
          const x0 = e.clientX;
          let x = startX;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDragging(true);
          startDrag({
            pointerId: e.pointerId,
            move: (ev) => {
              x = live.current.xAfterDrag(startX, (ev.clientX - x0) / width);
              live.current.onPreview(x);
            },
            end: (cancelled) => {
              setDragging(false);
              if (!cancelled && x !== startX) live.current.onCommit(x);
              else live.current.onPreview(null);
            },
          });
        }}
      >
        <div className="vw-dim" style={{ left: 0, width: pct(Math.max(0, w.left)) }} />
        <div className="vw-dim" style={{ left: pct(w.left + w.width), right: 0 }} />
        {/* before the window, so its words lie over the dashes */}
        {followed && (
          <div className="vw-followed" data-testid="vw-followed" style={{ left: pct(followed.left), top: pct(followed.top), width: pct(followed.width), height: pct(followed.height) }} />
        )}
        <div className="vw-window" data-testid="vw-window" style={{ left: pct(w.left), width: pct(w.width) }}>
          {phone && view.shape === "9:16" && (
            <>
              <span className="vw-phone top" data-testid="vw-phone-top" style={{ height: pct(PHONE_TOP) }} />
              <span className="vw-phone bottom" data-testid="vw-phone-bottom" style={{ height: pct(PHONE_BOTTOM) }} />
            </>
          )}
          {followed && <span className="vw-chip vw-following">Following the DJ</span>}
          {holding && <span className="vw-chip vw-following">{NOBODY_TEXT}</span>}
        </div>
        {dragging && <span className="vw-chip vw-tip">{`Drag ${view.dragTip}`}</span>}
      </div>
      {/* said out loud from out here: what is inside a slider is never read; always there, so the words arriving are the news */}
      <span className="sr-only" role="status">{holding ? NOBODY_TEXT : ""}</span>
    </>
  );
}

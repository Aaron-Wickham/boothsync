import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { usePlayhead, type PlayheadStore } from "../lib/playhead";
import { playheadGaps, playheadMask, type TextBox } from "../lib/playheadGaps";
import type { SnapHit } from "../lib/snap";
import { textWidth } from "../lib/songMap";
import { timeToX, type View } from "../lib/timeline";

/** Every word a row can hold where the playhead stands: names, sections, cuts, a row's message, the export's and a clip's chips, a clip's "Drop at 0:14". */
const ROW_TEXT = ".tl-tracks :is(.export-music-label, .song-name, .song-num, .song-bpm, .part-label, .lane-note, .cam-chip, .shot-label, .block-name, .block-off, .export-chip, .clip-chip, .clip-drop-label, .set-num), .tl-head-msg";
/** the snap label's gap from the line, and its padding both sides (px; `.tl-snap-label`) */
const LABEL_GAP_PX = 12;
const LABEL_PAD_PX = 20;
/** the air a time keeps from the line or the label (px) */
const TIME_AIR_PX = 3;
/** the clock may round a place it was sent to by this much (s) */
const LANDED_S = 0.002;

/** While it plays, the words are measured again at most this often: they move only with the view, which measures at once. */
const MEASURE_MS = 500;

/**
 * The playhead line, the only line through every row: the one part of the timeline that renders per frame of playback.
 * It breaks round a word it stands on, so a row's text reads whole on the row's own colour; a time in the ruler gives way to it.
 * `landed` (a scrub with Snap on): the line says what it landed on, beside its head.
 */
export default function PlayheadLine({ playhead, view, widthPx, playing, landed = null }: { playhead: PlayheadStore; view: View; widthPx: number; playing: boolean; landed?: ((t: number, view: View, widthPx: number) => SnapHit | null) | null }) {
  const t = usePlayhead(playhead);
  const x = widthPx > 0 ? timeToX(t, view, widthPx) : -1;
  const hit = landed?.(t, view, widthPx) ?? null;
  const label = hit && Math.abs(hit.t - t) <= LANDED_S ? hit.label : null;
  const labelPx = label ? LABEL_GAP_PX + textWidth(label) + LABEL_PAD_PX : 0;
  const toLeft = x + labelPx > widthPx;
  const hidden = useRef<HTMLElement[]>([]);
  const line = useRef<HTMLSpanElement>(null);
  const measured = useRef<{ view: View; widthPx: number; at: number; boxes: TextBox[]; times: { el: HTMLElement; left: number; right: number }[] } | null>(null);
  // the ruler stays put while the rows scroll under it: its words are measured again where they now stand
  const [, scrolled] = useReducer((n: number) => n + 1, 0);
  const shown = x >= 0 && x <= widthPx;
  useEffect(() => {
    const root = line.current?.closest(".timeline");
    if (!root) return;
    const onScroll = () => {
      measured.current = null;
      scrolled();
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [shown]);
  useLayoutEffect(() => {
    for (const time of hidden.current) time.removeAttribute("data-under");
    hidden.current = [];
    const el = line.current;
    const root = el?.closest(".timeline");
    const tracks = el?.closest(".tl-tracks");
    if (!el || !root || !tracks) return;
    const m = measured.current;
    const now = performance.now();
    if (!playing || !m || m.view !== view || m.widthPx !== widthPx || now - m.at > MEASURE_MS) {
      const at = tracks.getBoundingClientRect();
      const boxes: TextBox[] = [];
      for (const w of root.querySelectorAll(ROW_TEXT)) {
        const r = w.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) boxes.push({ left: r.left - at.left, right: r.right - at.left, top: r.top - at.top, bottom: r.bottom - at.top });
      }
      const times = [...root.querySelectorAll<HTMLElement>(".tick-time")].map((time) => {
        const r = time.getBoundingClientRect();
        return { el: time, left: r.left - at.left, right: r.right - at.left };
      });
      measured.current = { view, widthPx, at: now, boxes, times };
    }
    const from = x - (toLeft ? labelPx : 0) - TIME_AIR_PX;
    const to = x + (toLeft ? 0 : labelPx) + TIME_AIR_PX;
    hidden.current = measured.current!.times.filter((m) => m.right > m.left && m.right > from && m.left < to).map((m) => m.el);
    for (const time of hidden.current) time.setAttribute("data-under", "");
    const mask = playheadMask(playheadGaps(x, measured.current!.boxes));
    if (el.style.maskImage !== mask) el.style.maskImage = mask;
  });
  return shown ? (
    <div className="tl-playhead" data-testid="playhead" style={{ left: `${x}px` }} aria-hidden="true">
      <span ref={line} className="tl-playhead-line" />
      {label && <span className={toLeft ? "tl-snap-label to-left" : "tl-snap-label"}>{label}</span>}
    </div>
  ) : null;
}

import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { usePlayhead, type PlayheadStore } from "../lib/playhead";
import { playheadGaps, playheadMask, type TextBox } from "../lib/playheadGaps";
import { timeToX, type View } from "../lib/timeline";

/** Every word the ruler or a row can hold where the playhead stands: names, sections, cuts, a row's message, the export's and a clip's chips, a clip's "Drop at 0:14". */
const ROW_TEXT = ".tl-tracks :is(.tick-time, .export-music-label, .song-name, .song-num, .part-label, .lane-note, .cam-chip, .shot-label, .block-name, .block-off, .export-chip, .clip-chip, .clip-drop-label), .tl-head-msg";
/** While it plays, the words are measured again at most this often: they move only with the view, which measures at once. */
const MEASURE_MS = 500;

/**
 * The playhead line, the only line through every row: the one part of the timeline that renders per frame of playback.
 * It breaks round a word it stands on, so a row's text reads whole on the row's own colour.
 */
export default function PlayheadLine({ playhead, view, widthPx, playing }: { playhead: PlayheadStore; view: View; widthPx: number; playing: boolean }) {
  const t = usePlayhead(playhead);
  const x = widthPx > 0 ? timeToX(t, view, widthPx) : -1;
  const line = useRef<HTMLSpanElement>(null);
  const measured = useRef<{ view: View; widthPx: number; at: number; boxes: TextBox[] } | null>(null);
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
      measured.current = { view, widthPx, at: now, boxes };
    }
    const mask = playheadMask(playheadGaps(x, measured.current!.boxes));
    if (el.style.maskImage !== mask) el.style.maskImage = mask;
  });
  return shown ? (
    <div className="tl-playhead" data-testid="playhead" style={{ left: `${x}px` }} aria-hidden="true">
      <span ref={line} className="tl-playhead-line" />
    </div>
  ) : null;
}

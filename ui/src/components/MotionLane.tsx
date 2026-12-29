import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type MouseEvent as ReactMouseEvent } from "react";
import type { AnalysisData, Edit, EffectSettings, Shot } from "../api/types";
import { selectedShots, shotSelection, type EditSelection } from "../lib/editSelection";
import type { CamZoom } from "../lib/ladder";
import { motionWedges } from "../lib/motionRow";
import { xToTime, type View } from "../lib/timeline";
import { DenseWedges, isDense } from "./DenseCuts";
import { TrackHead } from "./TrackHead";
import { STYLE_WORDS } from "../lib/effects";
import "../styles/cutfeatures.css";

/** A cut this wide (px) or more marks that it has a Motion style (a dot; the tooltip names it). */
const STYLE_MIN_PX = 14;

/** `onRetry`: a Motion change wasn't saved, said here on its own row. */
export function MotionLaneHead({ onRetry }: { onRetry?: () => void }) {
  return (
    <TrackHead row="motion" icon="motion" name="Motion" className="motion-head" testId="motion-head">
      {onRetry && (
        <span className="tl-head-msg save-state danger-text">
          Not saved.
          <button type="button" className="btn ghost inline-btn danger-text" onClick={onRetry}>
            Try again
          </button>
        </span>
      )}
    </TrackHead>
  );
}

interface Props {
  shots: Shot[];
  view: View;
  widthPx: number;
  /** the Motion settings and the song map: the zoom and the words come from the ladder (lib/ladder) */
  fx: EffectSettings | null;
  data: Pick<AnalysisData, "songs" | "parts" | "drops"> | null;
  edit: Pick<Edit, "shots"> | null;
  /** each camera's zoom (Full / Half / Off), by id */
  cams?: CamZoom | null;
  /** the most each camera zooms before it is enlarged past its own pixels, by id (Keep sharp) */
  caps?: CamZoom | null;
  selection: EditSelection | null;
  /** clicking a cut's wedge selects that cut (its Motion level on the Motion step) */
  onSelect: (sel: EditSelection | null) => void;
  onSeek: (t: number) => void;
  /** the cuts never arrived: the Cuts row says so, and "No cuts yet" would be wrong */
  loadFailed?: boolean;
}

/**
 * The Motion row, under the Cuts row (spec §5.3): each cut's Motion as a wedge (zooming in grows across
 * the cut, zooming out shrinks), its height the zoom size. Hover or focus says what it zooms and where
 * that comes from; a click selects the cut; a cut with its own Motion carries the accent dot.
 */
function MotionLane({ shots, view, widthPx, fx, data, edit, cams, caps, selection, onSelect, onSeek, loadFailed }: Props) {
  const wedges = useMemo(() => motionWedges(shots, view, widthPx, fx, data, edit, cams, caps), [shots, view, widthPx, fx, data, edit, cams, caps]);
  const picked = useMemo(() => new Set(selectedShots(shots, selection)), [shots, selection]);
  const laneRef = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  // the tip is placed once, on focus: a pan, zoom or new edit moves the wedge from under it
  useEffect(() => setTip(null), [view.start, view.end, widthPx, shots]);
  // one tab stop (roving tabindex); while a wedge has focus, focus follows the selection
  const want = selectedShots(shots, selection)[0];
  const stop = wedges.find((w) => w.shot === want)?.shot ?? wedges[0]?.shot;
  useEffect(() => {
    const el = laneRef.current;
    const active = document.activeElement;
    if (!el || !(active instanceof HTMLElement) || !el.contains(active)) return;
    const s = el.querySelector<HTMLButtonElement>('button.motion-cut[tabindex="0"]');
    if (s && s !== active) s.focus();
  }, [selection]);
  const anyMotion = wedges.some((w) => w.height > 0) || shots.some((s) => s.effects.some((e) => e.kind === "motion"));

  const onFocus = (text: string) => (e: ReactFocusEvent<HTMLButtonElement>) => {
    if (!text) return;
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ text, left: Math.max(0, r.left), top: r.top });
  };
  const onClick = (s: Shot) => (e: ReactMouseEvent<HTMLButtonElement>) => {
    onSelect(shotSelection(s, shots));
    // a pointer seeks where it lands (like a cut on the Cuts row); ↵ goes to the cut's start
    const el = laneRef.current;
    if (e.detail === 0 || !el || widthPx <= 0) return onSeek(s.start);
    const x = Math.min(widthPx, Math.max(0, e.clientX - el.getBoundingClientRect().left));
    onSeek(Math.min(s.end, Math.max(s.start, xToTime(x, view, widthPx))));
  };

  // far zoom (audit U4): the wedges are drawn on a canvas; the tab stop and the selection stay buttons
  const dense = isDense(wedges.length, widthPx);
  const mounted = dense ? wedges.filter((w) => w.shot === stop || picked.has(w.shot)) : wedges;
  const drawn = useMemo(
    () => (dense ? wedges.map((w) => ({ left: w.left, width: w.width, styled: w.styles.length > 0, pieces: w.pieces.length ? w.pieces : [{ left: 0, width: 1, height: w.height, dir: w.dir }] })) : null),
    [dense, wedges],
  );
  /** a click on a drawn wedge: the cut under the pointer */
  const onLaneClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!dense || (e.target as Element).closest("button.motion-cut")) return;
    const el = laneRef.current;
    if (!el) return;
    const x = e.clientX - el.getBoundingClientRect().left;
    const w = wedges.find((v) => x >= v.left && x < v.left + v.width);
    if (w) onClick(w.shot)(e as unknown as ReactMouseEvent<HTMLButtonElement>);
  };

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- the cuts too narrow to be buttons are drawn: the mouse finds them here, the keys go from cut to cut
    <div
      ref={laneRef}
      className="motion-lane"
      role="group"
      aria-label="Motion"
      data-testid="motion-lane"
      data-dense={dense ? "true" : undefined}
      onPointerDown={dense ? (e) => e.stopPropagation() : undefined}
      onClick={dense ? onLaneClick : undefined}
    >
      {drawn && <DenseWedges wedges={drawn} widthPx={widthPx} />}
      {mounted.map((w) => {
        const isPicked = picked.has(w.shot);
        const styleWords = w.styles.map((x) => STYLE_WORDS[x]).join(", ");
        const name = `${w.label}${w.text ? `: ${w.text}` : ""}${styleWords ? ` · ${styleWords}` : ""}${w.own ? ", has its own Motion" : ""}${isPicked ? ", selected" : ""}.`;
        const tipText = [w.text, styleWords].filter(Boolean).join(" · ");
        return (
          <button
            key={w.key}
            type="button"
            className="motion-cut"
            style={{ left: `${w.left}px`, width: `${w.width}px` } as CSSProperties}
            tabIndex={w.shot === stop ? 0 : -1}
            aria-label={name}
            aria-current={isPicked ? "true" : undefined}
            title={tipText || undefined}
            // never a scrub: the click selects the cut and seeks
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onClick(w.shot)}
            onFocus={onFocus(tipText)}
            onBlur={() => setTip(null)}
          >
            {w.pieces.length > 0
              ? w.pieces.map((p, k) => p.height > 0 && <span key={k} className={`motion-wedge ${p.dir}`} style={{ left: `${p.left * 100}%`, width: `${p.width * 100}%`, right: "auto", height: `${Math.max(8, Math.round(p.height * 100))}%`, minHeight: 3 }} aria-hidden="true" />)
              : w.height > 0 && <span className={`motion-wedge ${w.dir}`} style={{ height: `${Math.max(8, Math.round(w.height * 100))}%`, minHeight: 3 }} aria-hidden="true" />}
            {w.own && <span className="custom-dot" aria-hidden="true" />}
            {w.styles.length > 0 && w.width >= STYLE_MIN_PX && (
              <span className="style-mark" data-testid="style-mark" aria-hidden="true" />
            )}
          </button>
        );
      })}
      {tip && (
        <span className="cut-tip" data-testid="motion-tip" aria-hidden="true" style={{ left: `${tip.left}px`, top: `${tip.top}px` }}>
          {tip.text}
        </span>
      )}
      {shots.length === 0 && !loadFailed && <span className="lane-note">No cuts yet</span>}
      {shots.length > 0 && !anyMotion && <span className="lane-note">No Motion on these cuts</span>}
    </div>
  );
}

export default memo(MotionLane);

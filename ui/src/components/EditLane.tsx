import { useEdgeDrag } from "../lib/edgeDrag";
import { HeadDot, TrackHead } from "./TrackHead";
import { memo, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type CSSProperties, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ApiError } from "../api/client";
import type { EditView, Grid, Project, Shot } from "../api/types";
import { gridBeats } from "../lib/cutsEdit";
import { inSentence, plural } from "../lib/editPanel";
import { shotAt, shotGeometry } from "../lib/edit";
import { cutCount, cutNumber } from "../lib/ladder";
import { DenseShots, isDense, type DenseShot } from "./DenseCuts";
import { effectLabels } from "../lib/effects";
import { extendTo, rangeSelection, selectedShots, shotSelection, type EditSelection } from "../lib/editSelection";
import { shotLabel, type ShotLabel } from "../lib/shotLabel";
import { fmtTime } from "../lib/songMap";
import { DRAG_THRESHOLD_PX } from "../lib/songMapEdit";
import { timeToX, xToTime, type CoverageBlock, type View } from "../lib/timeline";
import CamChip from "./CamChip";
import { roleLabel, spanTime } from "./Lane";
import RecSuffix from "./RecSuffix";
import { panAtEdge, useWindowDrag } from "./useWindowDrag";
import { OutsideMaster } from "./Timeline";

/** Shot label widths (UX spec, "Width rules"). */
const LABEL_MIN_PX = 72;
const CHIP_MIN_PX = 20;
const SUFFIX_MIN_PX = 120;
const GAP_WORDS_MIN_PX = 80;
const TINY_PX = 8;

const CUT_WORDS: Record<Shot["cut"], string> = {
  start: "start of the set",
  beat: "cut on the beat",
  kick: "cut on a kick, where the beat is unclear",
  drop: "cut on a drop",
  lock: "next to a locked cut",
  hand: "cut you placed",
  song: "start of a song",
  handover: "camera ran out of picture",
  hold: "no camera has picture, a frame holds",
  continue: "same camera, next file",
};

type Span = [number, number];

/** The parts of [start, end] that `covered` leaves open. */
export function uncovered(start: number, end: number, covered: Span[]): Span[] {
  const out: Span[] = [];
  let at = start;
  for (const [a, b] of [...covered].sort((x, y) => x[0] - y[0])) {
    if (b <= at) continue;
    if (a >= end) break;
    if (a > at) out.push([at, a]);
    at = Math.max(at, b);
  }
  if (at < end) out.push([at, end]);
  return out;
}

const intersect = (spans: Span[], start: number, end: number): Span[] =>
  spans.map(([a, b]): Span => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => b > a);

const PadlockIcon = () => (
  <svg className="shot-lock" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
    <rect x="1.5" y="4.5" width="7" height="5" rx="1" fill="currentColor" />
    <path d="M3 4.5V3a2 2 0 0 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

/** An edge moved from `from`, drawn at `to` until the engine answers. */
export interface HeldEdge {
  edge: "start" | "end";
  from: number;
  to: number;
}
/** where an edge is drawn: where it was dropped, while that saves */
export const drawnEdge = (held: HeldEdge[] | undefined, edge: "start" | "end", t: number) => held?.find((h) => h.edge === edge && Math.abs(h.from - t) < EDGE_EPS)?.to ?? t;

interface Props {
  shots: Shot[];
  project: Pick<Project, "cameras"> & Partial<Project>;
  /** camera id -> its coverage blocks (to find the part of a no_footage shot its camera still covers) */
  blocks: Record<string, CoverageBlock[]>;
  view: View;
  widthPx: number;
  masterDuration: number;
  selection: EditSelection | null;
  /** beat-unsure stretches of the grid (a held_unsure shot is marked over these) */
  unsure: Span[];
  /** seconds per beat, for "{n} beats" in a shot's name; null when unknown */
  beatPeriod: number | null;
  /** shown in the lane when there is no edit (and nothing to draw) */
  note: string | null;
  /** drop lines and anything else that runs through the lane */
  overlay?: ReactNode;
  onSelect: (sel: EditSelection | null) => void;
  /** right-click on a shot: the screen opens the shot menu at the pointer */
  onShotMenu?: (shot: Shot, x: number, y: number) => void;
  onSeek: (t: number) => void;
  /** a drag is on (auto-follow is suspended for it) */
  onDragActive: (on: boolean) => void;
  /** auto-pan during a drag, seconds */
  onPan: (dt: number) => void;
  /** Cuts: the starts of cuts with their own setting (lib/ladder customMarks): an accent dot and ", has its own setting" */
  marks?: number[];
  /** Cuts: why each cut is there (lib/ladder whyText): its hover title and description, and a tip while it has focus */
  why?: (shot: Shot) => string;
  /** Cuts: the selected cut's edges drag, snapped to these beats; release moves the edge from `t` to `to` */
  edgeDrag?: EdgeDragProps | null;
}

export interface EdgeDragProps {
  grid: Pick<Grid, "beats">;
  onMove: (edge: "start" | "end", t: number, to: number) => void;
  /** ← → on a focused edge: one beat, waiting its turn while an earlier step saves */
  onStep: (edge: "start" | "end", dir: 1 | -1) => void;
  /** a dropped edge waiting for the engine's answer: its handle stays there */
  held?: HeldEdge[];
  /** a change is in flight: no new drag starts */
  busy?: boolean;
}

const EDGE_EPS = 1e-3;

/** The shortest cut a hand edit may leave on either side of an edge (engine edit/cadence.py MIN_BEATS, edit_service.py MIN_HAND). */
export const MIN_CUT_BEATS = 2;

/** The grid beats an edge between `lo` and `hi` may sit on: both cuts keep MIN_CUT_BEATS, counted as the engine does. */
function edgeBeats(grid: Pick<Grid, "beats">, lo: number, hi: number): Grid["beats"] {
  const first = (t: number) => {
    const i = grid.beats.findIndex((b) => b.t >= t - EDGE_EPS);
    return i < 0 ? grid.beats.length : i;
  };
  return grid.beats.slice(first(lo) + MIN_CUT_BEATS, Math.max(0, first(hi) - MIN_CUT_BEATS + 1));
}

/** The grid beat nearest `t` that an edge between `lo` and `hi` may sit on. Null when none. */
export function snapEdge(grid: Pick<Grid, "beats">, t: number, lo: number, hi: number): number | null {
  let best: number | null = null;
  for (const b of edgeBeats(grid, lo, hi)) {
    if (best === null || Math.abs(b.t - t) < Math.abs(best - t)) best = b.t;
  }
  return best;
}

/** The next grid beat from `t` in `dir` that an edge between `lo` and `hi` may sit on; null when it can go no further that way. */
export function stepEdge(grid: Pick<Grid, "beats">, t: number, dir: 1 | -1, lo: number, hi: number): number | null {
  let best: number | null = null;
  for (const b of edgeBeats(grid, lo, hi)) {
    if (dir > 0 ? b.t <= t + EDGE_EPS : b.t >= t - EDGE_EPS) continue;
    if (best === null || Math.abs(b.t - t) < Math.abs(best - t)) best = b.t;
  }
  return best;
}

interface EdgeDragState {
  edge: "start" | "end";
  from: number;
  to: number;
  beats: number;
}

/** What a shot looks like apart from where it is: computed when the edit, cameras or analysis change, not per frame. */
interface Prepared {
  shot: Shot;
  index: number;
  l: ShotLabel;
  gaps: Span[];
  held: Span[];
  name: string;
  cls: string;
}

function prepare(shots: Shot[], project: Props["project"], blocks: Props["blocks"], unsure: Span[], beatPeriod: number | null): Prepared[] {
  return shots.map((s, i) => {
    const l = shotLabel(s, project);
    const covered: Span[] = l.camera ? (blocks[l.camera.id] ?? []).map((b): Span => [b.start, b.end]) : [];
    const noFootage = s.flags.includes("no_footage");
    const gaps: Span[] = !noFootage ? [] : !l.camera ? [[s.start, s.end]] : s.recording_id === null ? uncovered(s.start, s.end, covered) : [];
    const heldIn = s.flags.includes("held_unsure") ? intersect(unsure, s.start, s.end) : [];
    const held: Span[] = s.flags.includes("held_unsure") ? (heldIn.length ? heldIn : [[s.start, s.end]]) : [];
    const beats = beatPeriod ? Math.round((s.end - s.start) / beatPeriod) : null;
    const words = [
      CUT_WORDS[s.cut],
      noFootage && (gaps.length ? gaps : [[s.start, s.end] as Span]).map(([a, b]) => `no footage from ${spanTime(a)} to ${spanTime(b)}`).join(", "),
      s.flags.includes("held_unsure") && "held where the beat is unclear",
      s.flags.includes("held_frame") && "a still frame holds",
      s.flags.includes("held_ratio") && "held longer to keep the camera mix on target",
      s.flags.includes("only_footage") && "the only camera with footage here",
      s.locked && "locked",
      s.effects.length > 0 && `effects: ${inSentence(effectLabels(s).join(", "))}`,
    ].filter(Boolean);
    const who = l.camera ? `${l.label} ${roleLabel(l.camera.role)}${l.suffix ? ` from ${l.suffix}` : ""}` : "no camera";
    // a "continue" piece is no cut: the camera before carrying on into its next file, part of that cut
    const cont = s.cut === "continue";
    const name = `Cut ${cutNumber(shots, i)}${cont ? " continued" : ""}, ${who}, ${spanTime(s.start)} to ${spanTime(s.end)}${beats !== null ? `, ${plural(beats, "beat")}` : ""}, ${words.join(", ")}.`;
    const cls = ["shot", s.locked && "locked", noFootage && "no-footage", s.flags.includes("held_unsure") && "held-unsure", s.flags.includes("held_frame") && "held-frame", l.reuse && "reuse", !l.camera && "no-camera", cont && "continue", shots[i + 1]?.cut === "continue" && "continued"].filter(Boolean).join(" ");
    return { shot: s, index: i, l, gaps, held, name, cls };
  });
}

/** Index of the first shot ending at or after `t` (shots are in time order). */
function firstEndingAfter(shots: Shot[], t: number): number {
  let lo = 0;
  let hi = shots.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (shots[mid].end < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The EDIT lane: one button per shot, click / ⇧-click / drag selection snapped to whole shots.
 * Memoised, and everything that does not depend on the view is prepared once per edit: a frame of
 * playback (which only moves the playhead) does not render it.
 */
const EditLane = memo(function EditLane(props: Props) {
  const { shots, project, blocks, view, widthPx, masterDuration, selection, unsure, beatPeriod, note, overlay, marks } = props;
  const marked = useMemo(() => new Set(marks ?? []), [marks]);
  const live = useRef(props);
  live.current = props;
  const prepared = useMemo(() => prepare(shots, project, blocks, unsure, beatPeriod), [shots, project, blocks, unsure, beatPeriod]);
  const picked = useMemo(() => new Set(selectedShots(shots, selection)), [shots, selection]);
  const inRange = selection?.kind === "range";
  const laneRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<EdgeDragState | null>(null);
  const reportEdge = useEdgeDrag();
  const report = useRef(reportEdge);
  report.current = reportEdge;
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  // the tip is placed once, on focus: a pan, zoom or new edit moves the block from under it
  useEffect(() => setTip(null), [view.start, view.end, widthPx, shots]);
  /** a drag in progress (its window listeners) always ends: on cancel, and when the lane goes away mid-drag */
  const startDrag = useWindowDrag();
  // one tab stop (roving tabindex): ← → are the playhead's frame keys, so , . move between shots; while a
  // shot has focus, focus follows the selection they make
  useEffect(() => {
    const el = laneRef.current;
    const active = document.activeElement;
    if (!el || !(active instanceof HTMLElement) || !el.contains(active) || !active.classList.contains("shot")) return;
    const stop = el.querySelector<HTMLButtonElement>('button.shot[tabindex="0"]');
    if (stop && stop !== active) stop.focus();
  }, [selection]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !live.current.shots.length || (e.target as Element).closest(".lane-note a, .lane-note button")) return;
    e.stopPropagation(); // never a scrub, and playback continues
    e.preventDefault();
    const el = e.currentTarget;
    const trackLeft = () => el.getBoundingClientRect().left;
    const at = (clientX: number) => {
      const p = live.current;
      return xToTime(Math.min(p.widthPx, Math.max(0, clientX - trackLeft())), p.view, p.widthPx);
    };
    const x0 = e.clientX;
    const t0 = at(x0);
    const shift = e.shiftKey;
    const before = live.current.selection;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      const p = live.current;
      if (!dragging && Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) {
        dragging = true;
        p.onDragActive(true);
      }
      if (dragging) p.onSelect(rangeSelection(p.shots, t0, at(ev.clientX)));
    };
    const pan = (ev: PointerEvent, dt: number) => {
      const p = live.current;
      const by = dragging ? panAtEdge(ev.clientX - trackLeft(), p.widthPx, p.view, dt) : 0;
      if (by) p.onPan(by);
      return by !== 0;
    };
    const up = (ev: PointerEvent) => {
      if (dragging) return;
      const p = live.current;
      const t = at(ev.clientX);
      if (shift) p.onSelect(extendTo(p.shots, p.selection, t));
      else {
        p.onSelect(rangeSelection(p.shots, t, t));
        p.onSeek(t);
      }
    };
    // a cancelled press selects nothing, a cancelled drag puts back what was selected; either way it is switched off
    startDrag({ move, up, pan, cancel: () => dragging && live.current.onSelect(before), end: () => dragging && live.current.onDragActive(false) });
  };

  /** Drag one edge of the selected cut: snapped to beats, never nearer a neighbour's edge than the shortest cut; Esc cancels. */
  const onEdgeDown = (edge: "start" | "end", s: Shot) => (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = live.current.edgeDrag;
    if (e.button !== 0 || !g) return;
    e.stopPropagation(); // not a range drag on the lane, nor a scrub
    e.preventDefault();
    if (g.busy) return;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* the pointer is gone */
    }
    const all = live.current.shots;
    const i = all.indexOf(s);
    const prev = all[i - 1];
    const next = all[i + 1];
    const real = edge === "start" ? s.start : s.end;
    // while an earlier drag saves, this one goes on from what is drawn
    const from = drawnEdge(g.held, edge, real);
    const start = drawnEdge(g.held, "start", s.start);
    const end = drawnEdge(g.held, "end", s.end);
    const lo = edge === "start" ? (prev?.start ?? s.start) : start;
    const hi = edge === "start" ? end : (next?.end ?? s.end);
    const beatsTo = (to: number) => (edge === "start" ? gridBeats(g.grid, to, end) : gridBeats(g.grid, start, to));
    const at = (clientX: number) => {
      const p = live.current;
      const left = laneRef.current?.getBoundingClientRect().left ?? 0;
      return xToTime(Math.min(p.widthPx, Math.max(0, clientX - left)), p.view, p.widthPx);
    };
    let to = from;
    setDrag({ edge, from, to, beats: beatsTo(from) });
    live.current.onDragActive(true);
    report.current(from);
    const x0 = e.clientX;
    let dragging = false;
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) dragging = true;
      to = snapEdge(g.grid, at(ev.clientX), lo, hi) ?? from;
      setDrag({ edge, from, to, beats: beatsTo(to) });
      report.current(to);
    };
    // the view follows a pointer held at its edge, as far as the edge can go
    const pan = (ev: PointerEvent, dt: number) => {
      const p = live.current;
      const by = dragging ? panAtEdge(ev.clientX - (laneRef.current?.getBoundingClientRect().left ?? 0), p.widthPx, p.view, dt) : 0;
      if (by < 0 ? lo >= p.view.start : hi <= p.view.end) return false;
      if (by) p.onPan(by);
      return by !== 0;
    };
    startDrag({
      pointerId: e.pointerId,
      move,
      pan,
      up: () => {
        if (Math.abs(to - from) > EDGE_EPS) live.current.edgeDrag?.onMove(edge, real, to);
      },
      // release, Esc, pointercancel, a lost window or the lane going away mid-drag: all end here
      end: (cancelled) => {
        setDrag(null);
        live.current.onDragActive(false);
        report.current(null, cancelled);
      },
    });
  };

  /** A focused edge moves a beat with ← →: the start edge as well as the end, within the same limits as a drag. */
  const onEdgeKey = (edge: "start" | "end") => (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return; // ⌥← ⌥→ stay the screen's (the end edge, by key)
    // the edge takes the arrow: the playhead does not step a frame behind it
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) live.current.edgeDrag?.onStep(edge, e.key === "ArrowRight" ? 1 : -1);
  };

  const onShotFocus = (s: Shot) => (e: ReactFocusEvent<HTMLButtonElement>) => {
    const why = live.current.why;
    if (!why) return;
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ text: why(s), left: Math.max(0, r.left), top: r.top });
  };

  const visible: Prepared[] = [];
  if (widthPx > 0) for (let i = firstEndingAfter(shots, view.start); i < prepared.length && prepared[i].shot.start <= view.end; i++) visible.push(prepared[i]);
  const rangeShots = inRange ? shots.filter((s) => picked.has(s)) : [];
  const first = rangeShots[0];
  const last = rangeShots[rangeShots.length - 1];
  const want = inRange ? first : [...picked][0];
  const stop = visible.find((v) => v.shot === want)?.shot ?? visible[0]?.shot;
  // the selected cut's edge handles (Cuts): none at the set's start or end, which don't move
  const edgeDrag = props.edgeDrag;
  // the selected cut is one shot over every file of its camera: its start edge is its first record's, its end its last's
  const cutPieces = edgeDrag && selection?.kind === "shot" ? shots.filter((s) => picked.has(s)) : [];
  const cut = cutPieces[0];
  const cutLast = cutPieces[cutPieces.length - 1];
  const cutIndex = cut ? shots.indexOf(cut) : -1;
  const lastIndex = cutLast ? shots.indexOf(cutLast) : -1;
  const handles: { edge: "start" | "end"; t: number }[] = [];
  const held = edgeDrag?.held;
  const edgeAt = (edge: "start" | "end", t: number) => (drag?.edge === edge ? drag.to : drawnEdge(held, edge, t));
  if (cut && widthPx > 0) {
    // a file change inside a cut (a "continue" piece) is no edge to move
    if (cutIndex > 0 && cut.cut !== "continue") handles.push({ edge: "start", t: edgeAt("start", cut.start) });
    if (lastIndex < shots.length - 1 && shots[lastIndex + 1].cut !== "continue") handles.push({ edge: "end", t: edgeAt("end", cutLast.end) });
  }
  const why = props.why;
  // far zoom (audit U4): hundreds of cuts a few px wide are drawn on a canvas; the tab stop and the selection stay buttons
  const dense = isDense(visible.length, widthPx);
  const mounted = dense ? visible.filter((v) => v.shot === stop || picked.has(v.shot)) : visible;
  const drawn = useMemo<DenseShot[] | null>(() => {
    if (!dense) return null;
    return visible.map(({ shot: s, index, l }) => {
      const g = shotGeometry(s, view, widthPx);
      const left = Math.max(0, g.left);
      return { left, width: Math.min(widthPx, g.left + g.width) - left, color: l.color, locked: s.locked, joined: shots[index + 1]?.cut === "continue" };
    });
    // `visible` is rebuilt per render from these
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dense, prepared, view.start, view.end, widthPx]);
  // drawn cuts have no button of their own: a right-click finds the cut under the pointer
  const onLaneMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!dense || (e.target as Element).closest("button.shot")) return;
    const el = laneRef.current;
    const p = live.current;
    if (!el || p.widthPx <= 0) return;
    const s = shotAt(p.shots, xToTime(e.clientX - el.getBoundingClientRect().left, p.view, p.widthPx));
    if (!s) return;
    e.preventDefault();
    p.onShotMenu?.(s, e.clientX, e.clientY);
  };

  return (
    <div ref={laneRef} className="edit-lane" role="group" aria-label="Cuts" data-testid="edit-lane" data-dense={dense ? "true" : undefined} onPointerDown={onPointerDown} onContextMenu={onLaneMenu}>
      {drawn && <DenseShots shots={drawn} widthPx={widthPx} />}
      {mounted.map(({ shot: s, index, l, gaps, held, name, cls }) => {
        const g = shotGeometry(s, view, widthPx);
        const left = Math.max(0, g.left);
        const right = Math.min(widthPx, g.left + g.width);
        const w = right - left;
        const px = (a: number, b: number) => ({ left: `${timeToX(a, view, widthPx) - left}px`, width: `${timeToX(b, view, widthPx) - timeToX(a, view, widthPx)}px` });
        const isPicked = picked.has(s);
        const own = marked.has(s.start);
        const named = own ? `${name.slice(0, -1)}, has its own setting.` : name;
        return (
          <button
            key={index} // by place, not time: a cut resized from the keyboard is the same button and keeps the focus
            type="button"
            className={`${cls}${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${w < TINY_PX ? " tiny" : ""}`}
            style={{ left: `${left}px`, width: `${w}px`, "--shot-color": l.color } as CSSProperties}
            tabIndex={s === stop ? 0 : -1}
            aria-label={isPicked ? `${named.slice(0, -1)}, selected.` : named}
            title={why ? why(s) : undefined}
            onFocus={why ? onShotFocus(s) : undefined}
            onBlur={why ? () => setTip(null) : undefined}
            aria-current={isPicked && !inRange ? "true" : undefined}
            aria-pressed={isPicked && inRange ? true : undefined}
            onContextMenu={(e) => {
              e.preventDefault();
              live.current.onShotMenu?.(s, e.clientX, e.clientY);
            }}
            // pointer clicks are the lane's (select and seek where they land); ↵ selects the shot and goes to its start
            onClick={(e) => {
              if (e.detail !== 0) return;
              live.current.onSelect(shotSelection(s, live.current.shots));
              live.current.onSeek(s.start);
            }}
          >
            {gaps.map(([a, b]) => (
              <span key={`g${a}`} className="shot-gap" style={px(a, b)} aria-hidden="true">
                {timeToX(b, view, widthPx) - timeToX(a, view, widthPx) >= GAP_WORDS_MIN_PX ? "No footage" : null}
              </span>
            ))}
            {held.map(([a, b]) => (
              <span key={`h${a}`} className="shot-held" style={px(a, b)} aria-hidden="true" />
            ))}
            {l.camera && s.cut !== "continue" && w >= CHIP_MIN_PX && <CamChip n={l.number} color={l.color} reuse={l.reuse} />}
            {l.camera && s.cut !== "continue" && w >= LABEL_MIN_PX && (
              <span className="shot-label">
                <span className="clamp">{l.label}</span>
                {w >= SUFFIX_MIN_PX && <RecSuffix suffix={l.suffix} />}
              </span>
            )}
            {s.locked && w >= CHIP_MIN_PX && <PadlockIcon />}
            {own && <span className="custom-dot" aria-hidden="true" />}
          </button>
        );
      })}
      {first && last && widthPx > 0 && (
        <span
          className="shot-range"
          data-testid="shot-range"
          style={{
            left: `${Math.max(0, timeToX(first.start, view, widthPx))}px`,
            width: `${Math.min(widthPx, timeToX(last.end, view, widthPx)) - Math.max(0, timeToX(first.start, view, widthPx))}px`,
          }}
          aria-hidden="true"
        />
      )}
      {overlay}
      {drag && <span className="drag-origin" style={{ left: `${timeToX(drag.from, view, widthPx)}px` }} aria-hidden="true" />}
      {handles.map(({ edge, t }) => {
        const x = timeToX(t, view, widthPx);
        if (x < 0 || x > widthPx) return null;
        return (
          // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/role-supports-aria-props -- a separator with the focus is a control; aria-description is for every role (ARIA 1.3)
          <div
            key={edge}
            role="separator"
            aria-orientation="vertical"
            tabIndex={0}
            aria-label={edge === "start" ? "Start of cut" : "End of cut"}
            aria-valuemin={0}
            aria-valuemax={Math.round(masterDuration)}
            aria-valuenow={Math.round(t)}
            aria-valuetext={fmtTime(t)}
            aria-description="Drag, or use the left and right arrow keys to move it a beat."
            title={`${edge === "start" ? "Start" : "End"} of cut: drag, or ← → a beat`}
            className={`cut-edge ${edge}${drag?.edge === edge ? " dragging" : ""}`}
            style={{ left: `${x}px` }}
            onPointerDown={cut ? onEdgeDown(edge, edge === "start" ? cut : cutLast) : undefined}
            onKeyDown={cut ? onEdgeKey(edge) : undefined}
            // on a narrow cut the handles cover it whole: a right-click still opens the cut's menu
            onContextMenu={(e) => {
              const s = edge === "start" ? cut : cutLast;
              if (!s) return;
              e.preventDefault();
              live.current.onShotMenu?.(s, e.clientX, e.clientY);
            }}
          />
        );
      })}
      {drag && (
        <span className="edge-readout" data-testid="edge-readout" role="status" aria-live="off" style={{ left: `${timeToX(drag.to, view, widthPx)}px` }}>
          {plural(drag.beats, "beat")}
        </span>
      )}
      {tip && (
        <span className="cut-tip" data-testid="cut-tip" aria-hidden="true" style={{ left: `${tip.left}px`, top: `${tip.top}px` }}>
          {tip.text}
        </span>
      )}
      <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
      {note && <span className="lane-note">{note}</span>}
    </div>
  );
});
export default EditLane;

// ---- head and states ----------------------------------------------------------------------------------

/** Words in the lane itself when there is no edit to draw. */
export function editLaneNote(view: EditView | null, error: ApiError | null): string | null {
  if (!view) return error ? "Couldn't load your cuts." : null;
  if (view.edit) return null;
  if (view.warning?.code === "edit_unreadable") return "The saved cuts couldn't be read. Make cuts to start again.";
  if (view.status === "blocked") return "No cuts yet.";
  return "No cuts yet";
}

interface HeadProps {
  view: EditView | null;
  error: ApiError | null;
  /** what failed (EditHook.errorKind): a load reads "Couldn't load the edit.", a change "Not saved." */
  errorKind?: "load" | "change" | null;
  /** the failed change was a generate / re-cut / update (EditActions.genFail): "Couldn't generate the edit." */
  genFailed?: boolean;
  /** the Cuts panel says that itself, with its own Try again: once is enough */
  genShown?: boolean;
  saving: boolean;
  /** Retry after a failed load or "Not saved": asks the engine for the edit again */
  onRetry: () => void;
  /** Retry after a failed generate: runs it again */
  onRetryGenerate: () => void;
  /** the ⋯ menu */
  menu?: ReactNode;
  /** what a request in flight is called: "Saving…" (default) or "Updating…" */
  busy?: string | null;
  /** why edit verbs are refused (EditActions.blocked); shown when the engine says the edit is blocked */
  blocked?: string | null;
}

/** Head cell: how many cuts there are ("53 cuts"; "Cuts" before there are any), the ⋯. What the engine is doing is a dot; what went wrong is said beside the head, over the row. */
export function EditLaneHead({ view, error, errorKind, genFailed, genShown, saving, onRetry, onRetryGenerate, menu, busy, blocked }: HeadProps) {
  const edit = view?.edit ?? null;
  const checking = view ? Object.values(view.footage).some((s) => s === "running" || s === "pending") : false;
  const locked = edit ? edit.shots.filter((s) => s.locked).length : 0;
  const loadFailed = !!error && (!view || errorKind === "load");
  const failWords = loadFailed ? "Couldn't load your cuts. " : genFailed ? "Couldn't make the cuts. " : "Not saved. ";
  const retry = !loadFailed && genFailed ? onRetryGenerate : onRetry;
  const count = edit ? cutCount(edit.shots) : 0;
  const state = edit && view?.status === "blocked" && blocked ? blocked : checking ? "Checking footage…" : null;
  const dot = saving ? (
    <HeadDot tone="running" label={busy ?? "Saving…"} />
  ) : view?.status === "stale" && edit ? (
    <HeadDot tone="review" label="Out of date" />
  ) : state ? (
    <HeadDot tone={checking ? "running" : "review"} label={state} />
  ) : null;
  return (
    <TrackHead row="cuts" icon="cuts" name="Cuts" shown={edit ? plural(count, "cut") : undefined} title={edit ? [locked > 0 ? `${locked} locked` : null, `Liveliness ${Math.round(edit.stats.alive)}`].filter(Boolean).join(" · ") : undefined} className="edit-head" testId="edit-head">
      {dot}
      {edit ? (
        locked > 0 && <span className="sr-only">{`${locked} locked`}</span>
      ) : error && !view ? null : (
        !state && <span className="sr-only">No cuts yet.</span>
      )}
      {menu}
      {error && !(genFailed && genShown && !loadFailed) && (
        <span className="tl-head-msg save-state danger-text">
          {failWords}
          <button type="button" className="btn ghost inline-btn danger-text" onClick={retry}>
            Try again
          </button>
        </span>
      )}
    </TrackHead>
  );
}

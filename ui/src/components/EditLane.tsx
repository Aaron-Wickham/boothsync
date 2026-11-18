import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ApiError } from "../api/client";
import type { EditView, Grid, Project, Shot } from "../api/types";
import { gridBeats } from "../lib/cutsEdit";
import { plural } from "../lib/editPanel";
import { shotGeometry } from "../lib/edit";
import { effectLabels } from "../lib/effects";
import { extendTo, rangeSelection, selectedShots, shotSelection, type EditSelection } from "../lib/editSelection";
import { shotLabel, type ShotLabel } from "../lib/shotLabel";
import { DRAG_THRESHOLD_PX, EDGE_PAN_PX } from "../lib/songMapEdit";
import { timeToX, xToTime, type CoverageBlock, type View } from "../lib/timeline";
import CamChip from "./CamChip";
import { roleLabel, spanTime } from "./Lane";
import RecSuffix from "./RecSuffix";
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
  kick: "cut on a kick, beat unsure",
  drop: "cut on a drop",
  lock: "cut next to a locked shot",
  hand: "cut you placed",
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
  /** Cuts: the starts of cuts with their own setting (lib/ladder customMarks): an amber dot and ", has its own setting" */
  marks?: number[];
  /** Cuts: why each cut is there (lib/ladder whyText): its hover title and description, and a tip while it has focus */
  why?: (shot: Shot) => string;
  /** Cuts: the selected cut's edges drag, snapped to these beats; release moves the edge from `t` to `to` */
  edgeDrag?: EdgeDragProps | null;
}

export interface EdgeDragProps {
  grid: Pick<Grid, "beats">;
  onMove: (edge: "start" | "end", t: number, to: number) => void;
  /** a dropped edge waiting for the engine's answer: its handle stays there */
  held?: { edge: "start" | "end"; to: number } | null;
  /** a change is in flight: no new drag starts (as the ⌥ keys wait) */
  busy?: boolean;
}

const EDGE_EPS = 1e-3;

/** The grid beat nearest `t` strictly inside (lo, hi): an edge keeps at least a beat on each side. Null when none. */
export function snapEdge(grid: Pick<Grid, "beats">, t: number, lo: number, hi: number): number | null {
  let best: number | null = null;
  for (const b of grid.beats) {
    if (b.t <= lo + EDGE_EPS || b.t >= hi - EDGE_EPS) continue;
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
      s.flags.includes("held_unsure") && "held through beat unsure",
      s.flags.includes("held_ratio") && "held longer to keep the camera mix on target",
      s.flags.includes("only_footage") && "the only camera with footage here",
      s.locked && "locked",
      s.effects.length > 0 && `effects: ${effectLabels(s).join(", ").toLowerCase()}`,
    ].filter(Boolean);
    const who = l.camera ? `${l.label} ${roleLabel(l.camera.role)}${l.suffix ? ` from ${l.suffix}` : ""}` : "no camera";
    const name = `Shot ${i + 1}, ${who}, ${spanTime(s.start)} to ${spanTime(s.end)}${beats !== null ? `, ${beats} beats` : ""}, ${words.join(", ")}.`;
    const cls = ["shot", s.locked && "locked", noFootage && "no-footage", s.flags.includes("held_unsure") && "held-unsure", l.reuse && "reuse", !l.camera && "no-camera"].filter(Boolean).join(" ");
    return { shot: s, index: i, l, gaps, held, name, cls };
  });
}

/**
 * Effect marks (UX spec, EDIT lane): Flash ticks in a 6px band above the lock bar, drawn from the edit's
 * effect events (so they show whatever the preview switch says) and under the drop line. Motion has no
 * mark: every shot has one, so marks would be noise. Decorative, never animated.
 */
function FxBand({ shots, view, widthPx }: { shots: Shot[]; view: View; widthPx: number }) {
  const marks: ReactNode[] = [];
  for (const s of shots)
    s.effects.forEach((e, i) => {
      if (e.kind !== "flash") return;
      marks.push(<span key={`${s.start}-${i}`} className="fx-mark flash" style={{ left: `${timeToX(e.start, view, widthPx) + 1}px` }} />);
    });
  return (
    <div className="fx-band" aria-hidden="true" data-testid="fx-band">
      {marks}
    </div>
  );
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
  const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
  // the tip is placed once, on focus: a pan, zoom or new edit moves the block from under it
  useEffect(() => setTip(null), [view.start, view.end, widthPx, shots]);
  /** ends a drag in progress (its window listeners): also when the lane goes away mid-drag */
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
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
    let dragging = false;
    const move = (ev: PointerEvent) => {
      const p = live.current;
      if (!dragging && Math.abs(ev.clientX - x0) > DRAG_THRESHOLD_PX) {
        dragging = true;
        p.onDragActive(true);
      }
      if (!dragging) return;
      p.onSelect(rangeSelection(p.shots, t0, at(ev.clientX)));
      const x = ev.clientX - trackLeft();
      const secPerPx = (p.view.end - p.view.start) / Math.max(1, p.widthPx);
      if (x < EDGE_PAN_PX) p.onPan(-secPerPx * (EDGE_PAN_PX - x));
      else if (x > p.widthPx - EDGE_PAN_PX) p.onPan(secPerPx * (x - (p.widthPx - EDGE_PAN_PX)));
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const p = live.current;
      if (dragging) {
        p.onDragActive(false);
        return;
      }
      const t = at(ev.clientX);
      if (shift) p.onSelect(extendTo(p.shots, p.selection, t));
      else {
        p.onSelect(rangeSelection(p.shots, t, t));
        p.onSeek(t);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  /** Drag one edge of the selected cut: snapped to beats, never across a neighbour's edge; Esc cancels. */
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
    const from = edge === "start" ? s.start : s.end;
    const lo = edge === "start" ? (prev?.start ?? s.start) : s.start;
    const hi = edge === "start" ? s.end : (next?.end ?? s.end);
    const beatsTo = (to: number) => (edge === "start" ? gridBeats(g.grid, to, s.end) : gridBeats(g.grid, s.start, to));
    const at = (clientX: number) => {
      const p = live.current;
      const left = laneRef.current?.getBoundingClientRect().left ?? 0;
      return xToTime(Math.min(p.widthPx, Math.max(0, clientX - left)), p.view, p.widthPx);
    };
    let to = from;
    setDrag({ edge, from, to, beats: beatsTo(from) });
    live.current.onDragActive(true);
    const pid = e.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      to = snapEdge(g.grid, at(ev.clientX), lo, hi) ?? from;
      setDrag({ edge, from, to, beats: beatsTo(to) });
    };
    const end = () => {
      endDrag.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey, true);
      setDrag(null);
      live.current.onDragActive(false);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      end();
      if (Math.abs(to - from) > EDGE_EPS) g.onMove(edge, from, to);
    };
    const cancel = (ev: PointerEvent) => {
      if (ev.pointerId === pid) end();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      // the drag takes this Esc: the selection stays
      ev.preventDefault();
      ev.stopImmediatePropagation();
      end();
    };
    endDrag.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey, true);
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
  const cut = edgeDrag && selection?.kind === "shot" ? [...picked][0] : undefined;
  const cutIndex = cut ? shots.indexOf(cut) : -1;
  const handles: { edge: "start" | "end"; t: number }[] = [];
  const held = edgeDrag?.held;
  const edgeAt = (edge: "start" | "end", t: number) => (drag?.edge === edge ? drag.to : held?.edge === edge ? held.to : t);
  if (cut && widthPx > 0) {
    if (cutIndex > 0) handles.push({ edge: "start", t: edgeAt("start", cut.start) });
    if (cutIndex < shots.length - 1) handles.push({ edge: "end", t: edgeAt("end", cut.end) });
  }
  const why = props.why;

  return (
    <div ref={laneRef} className="edit-lane" role="group" aria-label="Edit" data-testid="edit-lane" onPointerDown={onPointerDown}>
      {visible.map(({ shot: s, l, gaps, held, name, cls }) => {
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
            key={`${s.start}-${s.end}`}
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
              live.current.onSelect(shotSelection(s));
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
            {l.camera && w >= CHIP_MIN_PX && <CamChip n={l.number} color={l.color} reuse={l.reuse} />}
            {l.camera && w >= LABEL_MIN_PX && (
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
      {widthPx > 0 && <FxBand shots={visible.map((v) => v.shot)} view={view} widthPx={widthPx} />}
      {overlay}
      {drag && <span className="drag-origin" style={{ left: `${timeToX(drag.from, view, widthPx)}px` }} aria-hidden="true" />}
      {handles.map(({ edge, t }) => {
        const x = timeToX(t, view, widthPx);
        if (x < 0 || x > widthPx) return null;
        return (
          <div
            key={edge}
            role="separator"
            aria-orientation="vertical"
            aria-label={edge === "start" ? "Start of cut" : "End of cut"}
            className={`cut-edge ${edge}${drag?.edge === edge ? " dragging" : ""}`}
            style={{ left: `${x}px` }}
            onPointerDown={cut ? onEdgeDown(edge, cut) : undefined}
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
  if (!view) return error ? "Couldn't load the edit." : null;
  if (view.edit) return null;
  if (view.warning?.code === "edit_unreadable") return "The saved edit couldn't be read. Generate edit to make a new one.";
  if (view.status === "blocked") return "No edit yet.";
  return "No edit yet. Generate one to see the cut here.";
}

interface HeadProps {
  view: EditView | null;
  error: ApiError | null;
  /** what failed (EditHook.errorKind): a load reads "Couldn't load the edit.", a change "Not saved." */
  errorKind?: "load" | "change" | null;
  /** the failed change was a generate / re-roll / update (EditActions.genFail): "Couldn't generate the edit." */
  genFailed?: boolean;
  saving: boolean;
  /** Retry after a failed load or "Not saved": asks the engine for the edit again */
  onRetry: () => void;
  /** Retry after a failed generate: runs it again */
  onRetryGenerate?: () => void;
  /** the ⋯ menu */
  menu?: ReactNode;
  /** what a request in flight is called: "Saving…" (default) or "Updating…" */
  busy?: string | null;
  /** why edit verbs are refused (EditActions.blocked); shown when the engine says the edit is blocked */
  blocked?: string | null;
  /** what the status counts: "cut" on the Cuts step, "shot" elsewhere */
  noun?: "shot" | "cut";
}

/** Head cell: "Edit", the state, "{k} locked" and the save state. */
export function EditLaneHead({ view, error, errorKind, genFailed, saving, onRetry, onRetryGenerate, menu, busy, blocked, noun = "shot" }: HeadProps) {
  const edit = view?.edit ?? null;
  const checking = view ? Object.values(view.footage).some((s) => s === "running" || s === "pending") : false;
  const locked = edit ? edit.shots.filter((s) => s.locked).length : 0;
  const loadFailed = !!error && (!view || errorKind === "load");
  const failWords = loadFailed ? "Couldn't load the edit. " : genFailed && onRetryGenerate ? "Couldn't generate the edit. " : "Not saved. ";
  const retry = !loadFailed && genFailed && onRetryGenerate ? onRetryGenerate : onRetry;
  const second = edit && view?.status === "blocked" && blocked ? blocked : checking ? "Checking footage…" : edit ? `${plural(edit.shots.length, noun)} · Alive ${Math.round(edit.stats.alive)}` : error && !view ? null : "No edit yet.";
  return (
    <div className="tl-head lane-head edit-head" data-testid="edit-head" data-error={error ? "true" : undefined}>
      <div className="lane-head-top">
        <span className="strong">Edit</span>
        {view?.status === "stale" && edit && <span className="badge review">Out of date</span>}
        {menu}
      </div>
      {(second || error) && (
        <div className="lane-head-note clamp">
          <span>{second}</span>
          {edit && locked > 0 && ` · ${locked} locked`}
          {(error || saving || edit) && (second ? " · " : "")}
          <span className="save-state">
            {error ? (
              <span className="danger-text">
                {failWords}
                <button type="button" className="btn ghost inline-btn danger-text" onClick={retry}>
                  Try again
                </button>
              </span>
            ) : saving ? (
              (busy ?? "Saving…")
            ) : edit ? (
              "Saved"
            ) : null}
          </span>
        </div>
      )}
    </div>
  );
}

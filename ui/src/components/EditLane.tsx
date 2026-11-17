import { memo, useEffect, useMemo, useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ApiError } from "../api/client";
import type { EditView, Project, Shot } from "../api/types";
import { shotGeometry } from "../lib/edit";
import { effectsAt } from "../lib/effects";
import { FX_NAME } from "../lib/effectsPanel";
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
      s.effects.length > 0 && `effects: ${effectsAt(s).map((k) => FX_NAME[k].toLowerCase()).join(", ")}`,
    ].filter(Boolean);
    const who = l.camera ? `${l.label} ${roleLabel(l.camera.role)}${l.suffix ? ` from ${l.suffix}` : ""}` : "no camera";
    const name = `Shot ${i + 1}, ${who}, ${spanTime(s.start)} to ${spanTime(s.end)}${beats !== null ? `, ${beats} beats` : ""}, ${words.join(", ")}.`;
    const cls = ["shot", s.locked && "locked", noFootage && "no-footage", s.flags.includes("held_unsure") && "held-unsure", l.reuse && "reuse", !l.camera && "no-camera"].filter(Boolean).join(" ");
    return { shot: s, index: i, l, gaps, held, name, cls };
  });
}

/** punch-in fall: 6px to 0 over the event, cubic (as the effect), cut off where its shot ends (`frac` of the full decay) */
const punchClip = (frac: number): string => {
  const pts = [0, 0.25, 0.5, 0.75, 1].map((q) => `${(q * 100).toFixed(1)}% ${((1 - (1 - q * frac) ** 3) * 100).toFixed(1)}%`);
  return `polygon(${pts.join(", ")}, 100% 100%, 0 100%)`;
};

/**
 * Effect marks (UX spec, EDIT lane): shapes in a 6px band above the lock bar, drawn from the edit's effect
 * events (so they show whatever the preview switch says) and under the drop line. Decorative, never animated.
 */
function FxBand({ shots, view, widthPx }: { shots: Shot[]; view: View; widthPx: number }) {
  const marks: ReactNode[] = [];
  const ramps = new Set<number>();
  let lastTick = -Infinity;
  for (const s of shots)
    s.effects.forEach((e, i) => {
      const key = `${s.start}-${i}`;
      const x0 = timeToX(e.start, view, widthPx);
      const x1 = timeToX(e.end, view, widthPx);
      switch (e.kind) {
        case "push_in": {
          const [r0, r1] = e.ramp ?? [e.start, e.end];
          if (ramps.has(r0)) return; // every shot of a build carries the same ramp
          ramps.add(r0);
          const a = timeToX(r0, view, widthPx);
          const w = timeToX(r1, view, widthPx) - a;
          if (w >= 1) marks.push(<span key={key} className="fx-mark push" style={{ left: `${a}px`, width: `${w}px` }} />);
          return;
        }
        case "punch_in": {
          const w = x1 - x0;
          if (w < 1) return;
          const full = timeToX(e.start + (e.decay_s ?? e.end - e.start), view, widthPx) - x0;
          marks.push(<span key={key} className="fx-mark punch" style={{ left: `${x0}px`, width: `${w}px`, clipPath: punchClip(full > 0 ? Math.min(1, w / full) : 1) }} />);
          return;
        }
        case "flash":
          marks.push(<span key={key} className="fx-mark flash" style={{ left: `${x0 + 1}px` }} />);
          return;
        case "stutter":
          marks.push(<span key={key} className="fx-mark stutter" style={{ left: `${x0}px` }} />);
          return;
        case "pulse":
          if (x0 - lastTick < 3) return; // ticks closer than 3px are not drawn
          lastTick = x0;
          marks.push(<span key={key} className="fx-mark pulse" style={{ left: `${x0}px` }} />);
      }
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
  const { shots, project, blocks, view, widthPx, masterDuration, selection, unsure, beatPeriod, note, overlay } = props;
  const live = useRef(props);
  live.current = props;
  const prepared = useMemo(() => prepare(shots, project, blocks, unsure, beatPeriod), [shots, project, blocks, unsure, beatPeriod]);
  const picked = useMemo(() => new Set(selectedShots(shots, selection)), [shots, selection]);
  const inRange = selection?.kind === "range";
  const laneRef = useRef<HTMLDivElement>(null);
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

  const visible: Prepared[] = [];
  if (widthPx > 0) for (let i = firstEndingAfter(shots, view.start); i < prepared.length && prepared[i].shot.start <= view.end; i++) visible.push(prepared[i]);
  const rangeShots = inRange ? shots.filter((s) => picked.has(s)) : [];
  const first = rangeShots[0];
  const last = rangeShots[rangeShots.length - 1];
  const want = inRange ? first : [...picked][0];
  const stop = visible.find((v) => v.shot === want)?.shot ?? visible[0]?.shot;

  return (
    <div ref={laneRef} className="edit-lane" role="group" aria-label="Edit" data-testid="edit-lane" onPointerDown={onPointerDown}>
      {visible.map(({ shot: s, l, gaps, held, name, cls }) => {
        const g = shotGeometry(s, view, widthPx);
        const left = Math.max(0, g.left);
        const right = Math.min(widthPx, g.left + g.width);
        const w = right - left;
        const px = (a: number, b: number) => ({ left: `${timeToX(a, view, widthPx) - left}px`, width: `${timeToX(b, view, widthPx) - timeToX(a, view, widthPx)}px` });
        const isPicked = picked.has(s);
        return (
          <button
            key={`${s.start}-${s.end}`}
            type="button"
            className={`${cls}${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${w < TINY_PX ? " tiny" : ""}`}
            style={{ left: `${left}px`, width: `${w}px`, "--shot-color": l.color } as CSSProperties}
            tabIndex={s === stop ? 0 : -1}
            aria-label={isPicked ? `${name.slice(0, -1)}, selected.` : name}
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
}

/** Head cell: "Edit", the state, "{k} locked" and the save state. */
export function EditLaneHead({ view, error, errorKind, genFailed, saving, onRetry, onRetryGenerate, menu, busy, blocked }: HeadProps) {
  const edit = view?.edit ?? null;
  const checking = view ? Object.values(view.footage).some((s) => s === "running" || s === "pending") : false;
  const locked = edit ? edit.shots.filter((s) => s.locked).length : 0;
  const loadFailed = !!error && (!view || errorKind === "load");
  const failWords = loadFailed ? "Couldn't load the edit. " : genFailed && onRetryGenerate ? "Couldn't generate the edit. " : "Not saved. ";
  const retry = !loadFailed && genFailed && onRetryGenerate ? onRetryGenerate : onRetry;
  const second = edit && view?.status === "blocked" && blocked ? blocked : checking ? "Checking footage…" : edit ? `${edit.shots.length} shot${edit.shots.length === 1 ? "" : "s"} · Alive ${Math.round(edit.stats.alive)}` : error && !view ? null : "No edit yet.";
  return (
    <div className="tl-head lane-head edit-head" data-testid="edit-head">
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
                  Retry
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

import { useRef, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { ApiError } from "../api/client";
import type { EditView, Project, Shot } from "../api/types";
import { shotGeometry } from "../lib/edit";
import { extendTo, rangeSelection, selectedShots, shotSelection, type EditSelection } from "../lib/editSelection";
import { shotLabel } from "../lib/shotLabel";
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
  onSeek: (t: number) => void;
  /** a drag is on (auto-follow is suspended for it) */
  onDragActive: (on: boolean) => void;
  /** auto-pan during a drag, seconds */
  onPan: (dt: number) => void;
}

/** The EDIT lane: one button per shot, click / ⇧-click / drag selection snapped to whole shots. */
export default function EditLane(props: Props) {
  const { shots, project, blocks, view, widthPx, masterDuration, selection, unsure, beatPeriod, note, overlay } = props;
  const live = useRef(props);
  live.current = props;
  const picked = selectedShots(shots, selection);
  const inRange = selection?.kind === "range";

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

  const visible = widthPx > 0 ? shots.filter((s) => s.end >= view.start && s.start <= view.end) : [];
  const first = picked[0];
  const last = picked[picked.length - 1];

  return (
    <div className="edit-lane" role="group" aria-label="Edit" data-testid="edit-lane" onPointerDown={onPointerDown}>
      {visible.map((s) => {
        const i = shots.indexOf(s);
        const g = shotGeometry(s, view, widthPx);
        const left = Math.max(0, g.left);
        const right = Math.min(widthPx, g.left + g.width);
        const w = right - left;
        const l = shotLabel(s, project);
        const covered: Span[] = l.camera ? (blocks[l.camera.id] ?? []).map((b): Span => [b.start, b.end]) : [];
        const gaps = s.flags.includes("no_footage") ? (l.camera && s.recording_id === null ? uncovered(s.start, s.end, covered) : l.camera ? [] : [[s.start, s.end] as Span]) : [];
        const held = s.flags.includes("held_unsure") ? (intersect(unsure, s.start, s.end).length ? intersect(unsure, s.start, s.end) : ([[s.start, s.end]] as Span[])) : [];
        const px = (a: number, b: number) => ({ left: `${timeToX(a, view, widthPx) - left}px`, width: `${timeToX(b, view, widthPx) - timeToX(a, view, widthPx)}px` });
        const beats = beatPeriod ? Math.round((s.end - s.start) / beatPeriod) : null;
        const words = [
          CUT_WORDS[s.cut],
          s.flags.includes("no_footage") && (gaps.length ? gaps : [[s.start, s.end] as Span]).map(([a, b]) => `no footage from ${spanTime(a)} to ${spanTime(b)}`).join(", "),
          s.flags.includes("held_unsure") && "held through beat unsure",
          s.flags.includes("held_ratio") && "held longer to keep the camera mix on target",
          s.flags.includes("only_footage") && "the only camera with footage here",
          s.locked && "locked",
        ].filter(Boolean);
        const name = `Shot ${i + 1}, ${l.camera ? `${l.label} ${roleLabel(l.camera.role)}${l.suffix ? ` from ${l.suffix}` : ""}` : "no camera"}, ${spanTime(s.start)} to ${spanTime(s.end)}${beats !== null ? `, ${beats} beats` : ""}, ${words.join(", ")}.`;
        const isPicked = picked.includes(s);
        const cls = ["shot", s.locked && "locked", s.flags.includes("no_footage") && "no-footage", s.flags.includes("held_unsure") && "held-unsure", l.reuse && "reuse", g.clipL && "clip-l", g.clipR && "clip-r", w < TINY_PX && "tiny", !l.camera && "no-camera"]
          .filter(Boolean)
          .join(" ");
        return (
          <button
            key={`${s.start}-${s.end}`}
            type="button"
            className={cls}
            style={{ left: `${left}px`, width: `${w}px`, "--shot-color": l.color } as CSSProperties}
            aria-label={name}
            aria-current={isPicked && !inRange ? "true" : undefined}
            aria-selected={isPicked && inRange ? true : undefined}
            // pointer clicks are the lane's (select and seek where they land); ↵ selects the shot and goes to its start
            onClick={(e) => {
              if (e.detail !== 0) return;
              props.onSelect(shotSelection(s));
              props.onSeek(s.start);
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
      {first && last && inRange && widthPx > 0 && (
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
      <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
      {note && <span className="lane-note">{note}</span>}
    </div>
  );
}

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
  saving: boolean;
  /** Retry after "Not saved": asks the engine for the edit again */
  onRetry: () => void;
  /** the ⋯ menu (Task 9): omitted until then */
  menu?: ReactNode;
}

/** Head cell: "Edit", the state, "{k} locked" and the save state. */
export function EditLaneHead({ view, error, saving, onRetry, menu }: HeadProps) {
  const edit = view?.edit ?? null;
  const checking = view ? Object.values(view.footage).some((s) => s === "running" || s === "pending") : false;
  const locked = edit ? edit.shots.filter((s) => s.locked).length : 0;
  const second = checking ? "Checking footage…" : edit ? `${edit.shots.length} shot${edit.shots.length === 1 ? "" : "s"} · Alive ${Math.round(edit.stats.alive)}` : error && !view ? "Couldn't load the edit." : "No edit yet.";
  return (
    <div className="tl-head lane-head edit-head" data-testid="edit-head">
      <div className="lane-head-top">
        <span className="strong">Edit</span>
        {view?.status === "stale" && edit && <span className="badge review">Out of date</span>}
        {menu}
      </div>
      <div className="lane-head-note clamp">{second}</div>
      {(edit || error) && (
        <div className="lane-head-note clamp">
          {edit && `${locked} locked · `}
          <span className="save-state">
            {error ? (
              <span className="danger-text">
                {"Not saved. "}
                <button type="button" className="btn ghost inline-btn danger-text" onClick={onRetry}>
                  Retry
                </button>
              </span>
            ) : saving ? (
              "Saving…"
            ) : edit ? (
              "Saved"
            ) : null}
          </span>
        </div>
      )}
    </div>
  );
}

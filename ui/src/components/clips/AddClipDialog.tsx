/**
 * "Add a clip": the only place in Clips that shows the full set. Its songs run along the top; the one picked is
 * drawn large below, with its drops. A click on a drop makes a clip of it; a drag over the sound makes one of that part.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { AnalysisData, Clip } from "../../api/types";
import { dropSpec, existingClip, rangeSpec, specKey, type ClipSpec } from "../../lib/clipBank";
import type { ClipSpanTimes } from "../../lib/clipHandles";
import { dragPick, dropsIn, firstPick, movePick, pickTooShort, songView } from "../../lib/clipPick";
import { mmss } from "../../lib/clipsStep";
import { fmtShort, songName } from "../../lib/songMap";
import { xToTime } from "../../lib/timeline";
import { useMasterPeaks } from "../../lib/useMasterPeaks";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/Icon";
import { MasterWave } from "../Timeline";
import { useWindowDrag } from "../useWindowDrag";

export interface AddAnswer {
  /** why it wasn't added; null when it was (the dialog is closed by the page) */
  error: string | null;
}

interface Props {
  projectId: string;
  data: AnalysisData;
  clips: Clip[];
  blocked: string | null;
  onAdd: (spec: ClipSpec) => Promise<AddAnswer>;
  onClose: () => void;
}

/** a press that moves less than this (px) is a click, not a drag over a part */
const DRAG_PX = 4;
/** the width drawn before the box is measured */
const FALLBACK_W = 640;
const KEY_S = 1;
const KEY_BIG_S = 5;

export function AddClipDialog({ projectId, data, clips, blocked, onAdd, onClose }: Props) {
  const [song, setSong] = useState(0);
  const [part, setPart] = useState<ClipSpanTimes | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wave = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_W);
  useEffect(() => {
    const el = wave.current;
    if (!el) return;
    const read = () => el.clientWidth > 0 && setWidth(el.clientWidth);
    read();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(read) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  const view = useMemo(() => songView(data, song), [data, song]);
  const drops = useMemo(() => dropsIn(data, view), [data, view]);
  const peaks = useMasterPeaks(projectId, true, view, data.duration_s, width);
  const total = data.duration_s || 1;
  const ofSet = (t: number) => `${(100 * t) / total}%`;
  const ofView = (t: number) => `${(100 * (Math.min(view.end, Math.max(view.start, t)) - view.start)) / (view.end - view.start || 1)}%`;
  const start = useWindowDrag();
  const busy = adding !== null;
  const off = busy || !!blocked;

  const add = async (spec: ClipSpec) => {
    if (off) return;
    setAdding(specKey(spec));
    setError(null);
    const r = await onAdd(spec);
    if (r.error === null) return; // the page closed this dialog
    setAdding(null);
    setError(r.error);
  };
  const timeAt = (clientX: number) => {
    const r = wave.current?.getBoundingClientRect();
    const w = r && r.width > 0 ? r.width : width;
    return Math.min(view.end, Math.max(view.start, xToTime(clientX - (r?.left ?? 0), view, w)));
  };
  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || off) return;
    const x0 = e.clientX;
    const from = timeAt(x0);
    const was = part;
    let moved = false;
    start({
      pointerId: e.pointerId,
      move: (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < DRAG_PX) return;
        moved = true;
        setError(null);
        setPart(dragPick(from, timeAt(ev.clientX), view));
      },
      cancel: () => setPart(was),
    });
  };
  const onEdge = (edge: "start" | "end") => (e: ReactPointerEvent) => {
    if (e.button !== 0 || off) return;
    e.stopPropagation();
    const was = part;
    start({ pointerId: e.pointerId, move: (ev) => setPart((p) => p && movePick(p, edge, timeAt(ev.clientX), view)), cancel: () => setPart(was) });
  };
  const onEdgeKey = (edge: "start" | "end") => (e: KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d || !part) return;
    e.preventDefault();
    setPart(movePick(part, edge, part[edge] + d * (e.shiftKey ? KEY_BIG_S : KEY_S), view));
  };
  const choose = (i: number) => {
    setSong(i);
    setPart(null);
    setError(null);
  };

  const short = !!part && pickTooShort(part);
  const len = part ? mmss(part.end - part.start) : null;
  const now = data.songs[song];
  return (
    <Dialog
      wide
      title="Add a clip"
      onClose={onClose}
      dismissible={!busy}
      initialFocus=".pick-song[aria-pressed='true']"
      actions={
        <>
          <p className="grow t-label" role="status">
            {blocked ?? (part ? (short ? `${len} is too short. A clip is at least 15 seconds.` : `${len} selected`) : "Click a drop, or drag over the sound.")}
          </p>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!part || short || !!blocked || (busy && adding !== (part && specKey(rangeSpec(part.start, part.end))))}
            busy={!!part && adding === specKey(rangeSpec(part.start, part.end))}
            busyLabel="Adding…"
            onClick={() => part && void add(rangeSpec(part.start, part.end))}
          >
            Add this part
          </Button>
        </>
      }
    >
      <div className="pick">
        <div className="pick-set" role="group" aria-label="Songs in your set">
          {data.songs.map((s, i) => (
            <button
              key={s.id}
              type="button"
              className="pick-song"
              aria-pressed={i === song}
              aria-label={songName(s, i)}
              title={songName(s, i)}
              style={{ left: ofSet(s.start), width: ofSet(s.end - s.start) }}
              onClick={() => choose(i)}
            >
              <span className="pick-song-n t-data">{i + 1}</span>
            </button>
          ))}
          {data.drops
            .filter((d) => d.visible)
            .map((d) => (
              <span key={d.id} className="pick-tick" style={{ left: ofSet(d.t) }} aria-hidden="true" />
            ))}
        </div>
        <div className="pick-head">
          <h3 className="t-heading">{now ? songName(now, song) : "Your set"}</h3>
          {!part && (
            <Button variant="ghost" size="sm" disabled={off} onClick={() => setPart(firstPick(view))}>
              Pick a part
            </Button>
          )}
          {part && (
            <Button variant="ghost" size="sm" disabled={off} onClick={() => setPart(null)}>
              Clear the part
            </Button>
          )}
        </div>
        <div ref={wave} className="pick-wave" data-testid="pick-wave" onPointerDown={onDown}>
          <MasterWave span={peaks.span} view={view} widthPx={width} dim={false} grid={null} gridDim={false} />
          {clips
            .filter((c) => c.end > view.start && c.start < view.end)
            .map((c) => (
              <span key={c.id} className="pick-have" style={{ left: ofView(c.start), right: `calc(100% - ${ofView(c.end)})` }} aria-hidden="true" />
            ))}
          {drops.map((d) => (
            <span key={d.id} className="pick-drop-line" style={{ left: ofView(d.t) }} aria-hidden="true" />
          ))}
          {part && (
            <div className={short ? "pick-part short" : "pick-part"} data-testid="pick-part" style={{ left: ofView(part.start), right: `calc(100% - ${ofView(part.end)})` }}>
              {(["start", "end"] as const).map((edge) => (
                <span
                  key={edge}
                  className={`pick-edge ${edge}`}
                  role="slider"
                  tabIndex={0}
                  aria-label={edge === "start" ? "Clip starts" : "Clip ends"}
                  aria-valuemin={Math.round(view.start)}
                  aria-valuemax={Math.round(view.end)}
                  aria-valuenow={Math.round(part[edge])}
                  aria-valuetext={`${fmtShort(part[edge])}, ${len} long`}
                  onPointerDown={onEdge(edge)}
                  onKeyDown={onEdgeKey(edge)}
                >
                  <span className="handle-grip" aria-hidden="true" />
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="pick-drops" role="group" aria-label="Drops in this song">
          {drops.map((d, i) => {
            const spec = dropSpec(d);
            const have = existingClip(clips, spec, data, 0);
            return (
              <Button key={d.id} disabled={off || !!have} busy={adding === specKey(spec)} busyLabel="Adding…" title={have ? `In your clips as “${have.name}”` : "Make a clip of this drop"} onClick={() => void add(spec)}>
                <Icon name={have ? "check" : "drops"} />
                {`Drop ${i + 1}`}
                <span className="t-data">{fmtShort(d.t)}</span>
              </Button>
            );
          })}
          {!drops.length && <p className="t-caption">No drops in this song. Drag over the sound to pick a part.</p>}
        </div>
        {error && (
          <p className="save-state danger-text" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

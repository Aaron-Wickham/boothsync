import { useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { EventSetView, Fps } from "../../api/types";
import { inOrder, locked, moveEdge, shared, tenth, type Edge } from "../../lib/eventSets";
import { camRow } from "../../lib/laneSizes";
import type { PlayheadStore } from "../../lib/playhead";
import { formatClock } from "../../lib/timecode";
import { blockGeometry, timeToX, xToTime, type LaneInfo, type View } from "../../lib/timeline";
import type { MasterPeaks } from "../../lib/useMasterPeaks";
import { Icon } from "../../ui/Icon";
import CamChip from "../CamChip";
import { useCanvasSize } from "../CheckPointStrip";
import { autoHeadW, nameFloors, type CamChipInfo } from "../Lane";
import PlayheadLine from "../PlayheadLine";
import { MasterWave, type MasterState } from "../Timeline";
import { OutsideMaster, TimelineRuler } from "../TimelineRuler";
import { useTimelineWheel } from "../useTimelineWheel";
import { panAtEdge, useWindowDrag } from "../useWindowDrag";

interface Props {
  lanes: LaneInfo[];
  chips: Record<string, CamChipInfo>;
  sets: EventSetView[];
  selected: string | null;
  onSelect: (id: string) => void;
  /** an edge on the move, and null when it is let go or taken back */
  onDraft: (s: EventSetView | null) => void;
  /** the edge was put down there */
  onEdge: (id: string, edge: Edge, t: number, key?: string) => void;
  /** the pictures follow the edge; null ends it */
  onEdgeDrag: (t: number | null, cancelled?: boolean) => void;
  master: MasterState;
  masterDuration: number;
  peaks: { span: MasterPeaks | null; error: boolean; retry: () => void };
  view: View;
  extent: View;
  widthPx: number;
  onWidth: (px: number) => void;
  onZoomAt: (factor: number, t: number) => void;
  onPan: (dt: number) => void;
  onScrub: (t: number, phase: "start" | "move" | "end") => void;
  playhead: PlayheadStore;
  playing: boolean;
  fps: Fps;
}

const EDGE_STEP_S = 0.1;
const EDGE_STEP_BIG_S = 1;

/** The night: a row of sets with edges to drag, the music, and where each camera recorded. Click or drag anywhere else to move the playhead. */
export default function SetsTimeline(props: Props) {
  const { lanes, chips, sets, selected, onSelect, onDraft, onEdge, onEdgeDrag, master, masterDuration, peaks, view, extent, widthPx, onWidth, playhead, playing, fps } = props;
  const root = useRef<HTMLElement>(null);
  const tracks = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const size = useCanvasSize(tracks);
  useLayoutEffect(() => {
    if (tracks.current) onWidth(tracks.current.clientWidth);
  }, [size, onWidth]);
  const live = useRef(props);
  live.current = props;
  useTimelineWheel(root, tracks, live);
  const startDrag = useWindowDrag();

  const timeAt = (clientX: number) => {
    const p = live.current;
    const x = clientX - (tracks.current?.getBoundingClientRect().left ?? 0);
    return xToTime(Math.min(p.widthPx, Math.max(0, x)), p.view, p.widthPx);
  };
  const panNear = (e: PointerEvent, dt: number) => {
    const p = live.current;
    const by = panAtEdge(e.clientX - (tracks.current?.getBoundingClientRect().left ?? 0), p.widthPx, p.view, dt);
    if (by) p.onPan(by);
    return by !== 0;
  };

  const onScrubDown = (e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest(".lane-note")) return;
    e.preventDefault(); // no text selection or focus jump while scrubbing
    let at = timeAt(e.clientX);
    let moved = false;
    props.onScrub(at, "start");
    const x0 = e.clientX;
    startDrag({
      pointerId: e.pointerId,
      move: (ev) => {
        moved ||= Math.abs(ev.clientX - x0) > 3;
        at = timeAt(ev.clientX);
        live.current.onScrub(at, "move");
      },
      pan: (ev, dt) => moved && panNear(ev, dt),
      end: () => live.current.onScrub(at, "end"),
    });
  };

  const onGripDown = (e: ReactPointerEvent, s: EventSetView, edge: Edge) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(s.id);
    (e.currentTarget as HTMLElement).focus();
    const off = timeAt(e.clientX) - s[edge]; // the edge keeps its place under the pointer
    let to: EventSetView | null = null;
    startDrag({
      pointerId: e.pointerId,
      move: (ev) => {
        to = moveEdge(s, edge, timeAt(ev.clientX) - off, masterDuration);
        onDraft(to);
        onEdgeDrag(to[edge]);
      },
      pan: panNear,
      up: () => to && to[edge] !== s[edge] && live.current.onEdge(s.id, edge, to[edge]),
      end: (cancelled) => {
        onDraft(null);
        if (to) onEdgeDrag(null, cancelled);
      },
    });
  };
  const onGripKey = (e: KeyboardEvent, s: EventSetView, edge: Edge) => {
    const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!dir || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    onEdge(s.id, edge, tenth(s[edge] + dir * (e.shiftKey ? EDGE_STEP_BIG_S : EDGE_STEP_S)), `${s.id} ${edge}`);
  };

  const headW = useMemo(() => autoHeadW(lanes), [lanes]);
  // a long camera name takes a second line, and its row the height for it
  const floors = useMemo(() => nameFloors(lanes, headW), [lanes, headW]);
  const rowStyle = (id: string) => (floors[camRow(id)] ? ({ "--lane-h": `max(var(--sets-cam-h), ${floors[camRow(id)]}px)` } as CSSProperties) : undefined);

  return (
    <section ref={root} className="timeline panel sets-timeline" aria-label="Timeline" style={{ "--lane-head-w": `${headW}px` } as CSSProperties}>
      <div className="tl-heads">
        <div className="tl-head ruler-head" />
        <div className="tl-head sets-head">
          <span className="tl-head-icon" aria-hidden="true">
            <Icon name="cuts" />
          </span>
          <span className="tl-head-name">Sets</span>
        </div>
        <div className="tl-head master-head">
          <span className="tl-head-icon" aria-hidden="true">
            <Icon name="music" />
          </span>
          <span className="tl-head-name">Music</span>
        </div>
        {lanes.map((l) => (
          <div key={l.camera.id} className="tl-head sets-cam-head" style={rowStyle(l.camera.id)}>
            <span className="tl-head-icon">
              <CamChip {...chips[l.camera.id]} />
            </span>
            <span className="tl-head-name">{l.camera.label}</span>
          </div>
        ))}
      </div>
      <div ref={tracks} className="tl-tracks" data-testid="tracks" onPointerDown={onScrubDown}>
        <TimelineRuler ref={ruler} view={view} extent={extent} widthPx={widthPx} playhead={playhead} playing={playing} fps={fps} masterDuration={masterDuration} />
        <div className="sets-lane" role="group" aria-label="Sets">
          {widthPx > 0 &&
            inOrder(sets).map((s, i) => {
              const { left, width } = blockGeometry(s, view, widthPx);
              if (left > widthPx || left + width < 0) return null;
              const on = s.id === selected;
              return (
                <div key={s.id} className="set-block" data-set={s.id} data-level={i % 2} data-selected={on || undefined} data-locked={locked(s) || undefined} style={{ left: `${left}px`, width: `${width}px` }}>
                  <button type="button" className="set-block-pick" aria-pressed={on} aria-label={`${i + 1}. ${s.name}`} title={s.name} onClick={() => onSelect(s.id)}>
                    <span className="set-num">{i + 1}</span>
                  </button>
                  {!locked(s) &&
                    (["start", "end"] as const).map((edge) => (
                      <span
                        key={edge}
                        role="slider"
                        tabIndex={on ? 0 : -1}
                        className="set-grip"
                        data-edge={edge}
                        aria-label={`${s.name}, ${edge}`}
                        aria-valuemin={0}
                        aria-valuemax={masterDuration}
                        aria-valuenow={s[edge]}
                        aria-valuetext={formatClock(s[edge])}
                        onPointerDown={(e) => onGripDown(e, s, edge)}
                        onKeyDown={(e) => onGripKey(e, s, edge)}
                      />
                    ))}
                </div>
              );
            })}
        </div>
        <div className={`tl-master${master === "offline" ? " hatch-offline" : ""}`} data-testid="master-lane">
          {master === "ok" && <MasterWave span={peaks.span} view={view} widthPx={widthPx} dim={peaks.error} grid={null} gridDim={false} />}
          {shared(sets).map((x) => {
            const { left, width } = blockGeometry(x, view, widthPx);
            return <span key={x.start} className="sets-shared" style={{ left: `${left}px`, width: `${width}px` }} aria-hidden="true" />;
          })}
          <OutsideMaster view={view} widthPx={widthPx} masterDuration={masterDuration} />
          {master === "offline" && <span className="lane-note">The music's drive isn't connected.</span>}
          {master === "ok" && peaks.error && (
            <span className="lane-note">
              Waveform unavailable.{" "}
              <button type="button" className="btn ghost inline-btn" onClick={peaks.retry}>
                Try again
              </button>
            </span>
          )}
        </div>
        {lanes.map((l) => (
          <div key={l.camera.id} className="sets-cam" data-camera={l.camera.id} style={rowStyle(l.camera.id)}>
            {l.blocks.map((b) => {
              const x0 = Math.max(0, timeToX(b.start, view, widthPx));
              const x1 = Math.min(widthPx, timeToX(b.end, view, widthPx));
              return x1 > x0 && <span key={b.recId} style={{ left: `${x0}px`, width: `${x1 - x0}px`, backgroundColor: chips[l.camera.id]?.color }} />;
            })}
          </div>
        ))}
        <PlayheadLine playhead={playhead} view={view} widthPx={widthPx} playing={playing} />
      </div>
    </section>
  );
}

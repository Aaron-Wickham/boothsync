import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../api/client";
import type { Fps, SyncResult } from "../api/types";
import { statusClass, statusLabel } from "../lib/status";
import { cropGuide, gridLayout, parseAspect, syncReadout, type CoverageBlock, type LaneInfo } from "../lib/timeline";
import { roleLabel } from "./Lane";

/** A stalled follower shows "Buffering" only after this, so ordinary seeks don't flash it. */
export const BUFFERING_DELAY_MS = 300;

export interface VideoEvents {
  /** Element mounted (el) or unmounted (null). The callback per recording is stable across renders. */
  register: (recId: string, el: HTMLVideoElement | null) => void;
  /** A follower finished a seek. */
  onSeeked: (recId: string) => void;
}

/** Slate for the active recording when it has no playable proxy, by cause. */
function proxySlate(b: CoverageBlock): string {
  if (b.offline) return "Offline. Connect the drive.";
  if (b.proxyJob === "running" || b.proxyJob === "queued") return "Proxy is still building. It will play when it's ready.";
  if (b.proxyJob === "failed") return "Proxy failed. Retry from the jobs menu.";
  return "No proxy yet.";
}

interface TileProps {
  lane: LaneInfo;
  projectId: string;
  sync: Record<string, SyncResult>;
  fps: Fps;
  /** Recording under the playhead, null when the camera has no footage there. */
  activeRec: string | null;
  outputAspect: number;
  selected: boolean;
  maximised: boolean;
  /** Cameras hidden while this one is maximised. */
  hiddenCount: number;
  hidden: boolean;
  style?: CSSProperties;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  events: VideoEvents;
  /** Focus target after a restore. */
  selectRef: (camId: string, el: HTMLButtonElement | null) => void;
}

function CameraTile(p: TileProps) {
  const { lane, projectId, sync, fps, activeRec, outputAspect, selected, maximised, hiddenCount, hidden, style, onSelect, onToggleMax, events } = p;
  const { camera, blocks, badge } = lane;
  const name = `${camera.label}, ${roleLabel(camera.role)}`;
  const [stalled, setStalled] = useState(false);
  const [seeking, setSeeking] = useState(false);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const els = useRef(new Map<string, HTMLVideoElement>());

  // One stable ref callback per recording: React then calls it only on mount and unmount, never per render.
  const refs = useRef(new Map<string, (el: HTMLVideoElement | null) => void>());
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const refFor = (recId: string) => {
    let fn = refs.current.get(recId);
    if (!fn) {
      fn = (el) => {
        if (el) els.current.set(recId, el);
        else els.current.delete(recId);
        eventsRef.current.register(recId, el);
      };
      refs.current.set(recId, fn);
    }
    return fn;
  };

  const clearStall = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setStalled(false);
  }, []);
  useEffect(() => clearStall, [clearStall]);
  useEffect(() => {
    clearStall();
    setSeeking(false);
  }, [activeRec, clearStall]);

  const active = blocks.find((b) => b.recId === activeRec) ?? null;
  const rec = camera.recordings.find((r) => r.id === (active?.recId ?? blocks[0]?.recId)) ?? camera.recordings[0];
  const aspect = parseAspect(rec?.media[0]?.aspect_label ?? "");
  const guide = aspect ? cropGuide(aspect, outputAspect) : null;
  const readoutSync = rec ? sync[rec.id] : undefined;

  let slate: string | null = null;
  let retry: (() => void) | null = null;
  if (!blocks.length) slate = Object.values(lane.unsyncedStatus).includes("running") ? "Syncing…" : "Not synced";
  else if (!active) slate = "No footage here";
  else if (!active.hasProxy) slate = proxySlate(active);
  else if (failed.has(active.recId)) {
    slate = "Couldn't load the proxy.";
    const id = active.recId;
    retry = () => {
      setFailed((cur) => {
        const next = new Set(cur);
        next.delete(id);
        return next;
      });
      els.current.get(id)?.load();
    };
  } else if (stalled) slate = "Buffering";

  return (
    <div
      className={`tile${selected ? " selected" : ""}${maximised ? " max" : ""}${seeking ? " seeking" : ""}`}
      style={style}
      hidden={hidden}
      data-testid={`tile-${camera.id}`}
    >
      <div className="tile-box">
        {blocks
          .filter((b) => b.hasProxy)
          .map((b) => (
            <video
              key={b.recId}
              ref={refFor(b.recId)}
              src={api.proxyUrl(projectId, b.recId)}
              muted
              playsInline
              preload={b.recId === activeRec ? "auto" : "metadata"}
              aria-label={name}
              hidden={b.recId !== activeRec || failed.has(b.recId)}
              onWaiting={() => {
                if (b.recId !== activeRec || timer.current) return;
                timer.current = setTimeout(() => {
                  timer.current = null;
                  setStalled(true);
                }, BUFFERING_DELAY_MS);
              }}
              onPlaying={clearStall}
              onCanPlay={clearStall}
              onSeeking={() => b.recId === activeRec && setSeeking(true)}
              onSeeked={() => {
                if (b.recId === activeRec) {
                  setSeeking(false);
                  clearStall();
                }
                eventsRef.current.onSeeked(b.recId);
              }}
              onError={() => {
                setSeeking(false);
                setFailed((cur) => new Set(cur).add(b.recId));
              }}
            />
          ))}
        {guide && !slate && <span className="crop-guide" style={{ width: `${guide.w}%`, height: `${guide.h}%` }} aria-hidden="true" />}
        <button
          type="button"
          ref={(el) => p.selectRef(camera.id, el)}
          className="tile-select"
          aria-label={active?.reason ? `${name}, ${active.reason}` : name}
          aria-pressed={selected}
          aria-keyshortcuts="Enter"
          onFocus={() => onSelect(camera.id)}
          onClick={() => onSelect(camera.id)}
          onDoubleClick={() => onToggleMax(camera.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onToggleMax(camera.id);
            }
          }}
        />
        {slate && (
          <div className="slate">
            <span>
              {slate}
              {retry && (
                <>
                  {" "}
                  <button type="button" className="btn ghost inline-btn" onClick={retry}>
                    Retry
                  </button>
                </>
              )}
            </span>
          </div>
        )}
        <div className="tile-cap">
          <div className="row">
            <span className="clamp">{`${camera.label} · ${roleLabel(camera.role)}`}</span>
            {badge && <span className={`badge ${statusClass(badge)}`}>{statusLabel(badge)}</span>}
          </div>
          {readoutSync && blocks.length > 0 && <div className="tile-readout mono">{syncReadout(readoutSync, fps)}</div>}
          {active?.reason && <div className="tile-readout">{active.reason}</div>}
        </div>
        <div className="tile-tools">
          {maximised && hiddenCount > 0 && <span className="badge offline">{`${hiddenCount} ${hiddenCount === 1 ? "camera" : "cameras"} hidden`}</span>}
          {maximised ? (
            <button type="button" className="btn ghost" onClick={() => onToggleMax(camera.id)}>
              Restore · Esc
            </button>
          ) : (
            <button type="button" className="btn ghost tile-max" aria-label={`Maximise ${camera.label}`} onClick={() => onToggleMax(camera.id)}>
              <span aria-hidden="true">⤢</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface Props {
  lanes: LaneInfo[];
  projectId: string;
  sync: Record<string, SyncResult>;
  fps: Fps;
  /** camera id -> recording under the playhead */
  active: Record<string, string | null>;
  outputAspect: number;
  selectedCam: string | null;
  maximised: string | null;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  events: VideoEvents;
}

/** Every camera at once: 1–3 in a row, 4 as 2×2, 5 as 3 + 2. A tile can be maximised (button, double-click or ↵). */
function VideoGrid({ lanes, projectId, sync, fps, active, outputAspect, selectedCam, maximised, onSelect, onToggleMax, events }: Props) {
  const max = maximised && lanes.some((l) => l.camera.id === maximised) ? maximised : null;
  const layout = gridLayout(max ? 1 : lanes.length);
  const style = { "--cols": layout.cols, "--rows": layout.rows } as CSSProperties;
  const selectButtons = useRef(new Map<string, HTMLButtonElement>());
  const selectRef = useCallback((camId: string, el: HTMLButtonElement | null) => {
    if (el) selectButtons.current.set(camId, el);
    else selectButtons.current.delete(camId);
  }, []);
  // after a restore, focus goes back to the camera that was maximised
  const wasMax = useRef<string | null>(null);
  useEffect(() => {
    if (wasMax.current && !max) selectButtons.current.get(wasMax.current)?.focus();
    wasMax.current = max;
  }, [max]);

  let shown = 0;
  return (
    <section className="video-grid" style={style} aria-label="Cameras">
      {lanes.map((l) => {
        const hidden = max !== null && l.camera.id !== max;
        const cell = hidden ? undefined : layout.cells[shown++];
        return (
          <CameraTile
            key={l.camera.id}
            lane={l}
            projectId={projectId}
            sync={sync}
            fps={fps}
            activeRec={active[l.camera.id] ?? null}
            outputAspect={outputAspect}
            selected={l.camera.id === selectedCam}
            maximised={l.camera.id === max}
            hiddenCount={lanes.length - 1}
            hidden={hidden}
            style={cell ? { gridColumn: `${cell.col} / span 2` } : undefined}
            onSelect={onSelect}
            onToggleMax={onToggleMax}
            events={events}
            selectRef={selectRef}
          />
        );
      })}
    </section>
  );
}

export default memo(VideoGrid);

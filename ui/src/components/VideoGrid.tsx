import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../api/client";
import { statusClass, statusLabel } from "../lib/status";
import { cropGuide, gridLayout, parseAspect, type LaneInfo } from "../lib/timeline";
import { roleLabel } from "./Lane";

/** A stalled follower shows "Buffering" only after this, so ordinary seeks don't flash it. */
export const BUFFERING_DELAY_MS = 300;

interface TileProps {
  lane: LaneInfo;
  projectId: string;
  /** Recording under the playhead, null when the camera has no footage there. */
  activeRec: string | null;
  outputAspect: number;
  selected: boolean;
  maximised: boolean;
  hidden: boolean;
  style?: CSSProperties;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  register: (recId: string, el: HTMLVideoElement | null) => void;
}

function CameraTile({ lane, projectId, activeRec, outputAspect, selected, maximised, hidden, style, onSelect, onToggleMax, register }: TileProps) {
  const { camera, blocks, badge } = lane;
  const name = `${camera.label}, ${roleLabel(camera.role)}`;
  const [stalled, setStalled] = useState(false);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearStall = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setStalled(false);
  };
  useEffect(() => clearStall, []);
  useEffect(() => clearStall(), [activeRec]);

  const active = blocks.find((b) => b.recId === activeRec) ?? null;
  const rec = camera.recordings.find((r) => r.id === (active?.recId ?? blocks[0]?.recId)) ?? camera.recordings[0];
  const aspect = parseAspect(rec?.media[0]?.aspect_label ?? "");
  const guide = aspect ? cropGuide(aspect, outputAspect) : null;

  let slate: string | null = null;
  if (!blocks.length) slate = "Not synced";
  else if (!active) slate = "No footage here";
  else if (!active.hasProxy) slate = active.offline ? "Offline. Connect the drive." : "No proxy yet";
  else if (failed.has(active.recId)) slate = "Couldn't load the proxy";
  else if (stalled) slate = "Buffering";

  return (
    <figure
      className={`tile${selected ? " selected" : ""}${maximised ? " max" : ""}`}
      style={style}
      hidden={hidden}
      data-testid={`tile-${camera.id}`}
      tabIndex={0}
      aria-label={`${name}${maximised ? ", maximised" : ""}`}
      onClick={() => onSelect(camera.id)}
      onDoubleClick={() => onToggleMax(camera.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onToggleMax(camera.id);
        }
      }}
    >
      <div className="tile-box">
        {blocks
          .filter((b) => b.hasProxy)
          .map((b) => (
            <video
              key={b.recId}
              ref={(el) => register(b.recId, el)}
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
              onSeeked={clearStall}
              onCanPlay={clearStall}
              onError={() => setFailed((cur) => new Set(cur).add(b.recId))}
            />
          ))}
        {guide && !slate && <span className="crop-guide" style={{ width: `${guide.w}%`, height: `${guide.h}%` }} aria-hidden="true" />}
        {slate && <div className="slate">{slate}</div>}
        <figcaption className="tile-cap">
          <span className="clamp">{`${camera.label} · ${roleLabel(camera.role)}`}</span>
          {badge && <span className={`badge ${statusClass(badge)}`}>{statusLabel(badge)}</span>}
        </figcaption>
      </div>
    </figure>
  );
}

interface Props {
  lanes: LaneInfo[];
  projectId: string;
  /** camera id -> recording under the playhead */
  active: Record<string, string | null>;
  outputAspect: number;
  selectedCam: string | null;
  maximised: string | null;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  register: (recId: string, el: HTMLVideoElement | null) => void;
}

/** Every camera at once: 1–3 in a row, 4 as 2×2, 5 as 3 + 2. Double-click (or ↵) maximises one. */
function VideoGrid({ lanes, projectId, active, outputAspect, selectedCam, maximised, onSelect, onToggleMax, register }: Props) {
  const max = maximised && lanes.some((l) => l.camera.id === maximised) ? maximised : null;
  const layout = gridLayout(max ? 1 : lanes.length);
  const style = { "--cols": layout.cols, "--rows": layout.rows } as CSSProperties;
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
            activeRec={active[l.camera.id] ?? null}
            outputAspect={outputAspect}
            selected={l.camera.id === selectedCam}
            maximised={l.camera.id === max}
            hidden={hidden}
            style={cell ? { gridColumn: `${cell.col} / span 2` } : undefined}
            onSelect={onSelect}
            onToggleMax={onToggleMax}
            register={register}
          />
        );
      })}
    </section>
  );
}

export default memo(VideoGrid);

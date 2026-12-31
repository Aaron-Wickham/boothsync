import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { api } from "../api/client";
import type { SyncResult } from "../api/types";
import type { FollowerVideo } from "../lib/playback";
import { statusClass, statusLabel } from "../lib/status";
import { useSlowLoad } from "../lib/useSlowLoad";
import { cropGuide, gridLayout, parseAspect, syncReadout, type CoverageBlock, type LaneInfo } from "../lib/timeline";
import { LiveColourContext } from "../lib/liveColour";
import { viewOf360 } from "../lib/sphere";
import { AimContext } from "../lib/useFollows";
import CamChip from "./CamChip";
import { ColourCanvas } from "./ColourCanvas";
import { OriginalVideo } from "./OriginalVideo";
import { roleLabel, type CamChipInfo } from "./Lane";
import type { ProgramFx } from "../lib/useProgramEffects";
import { ProgramOverlay, type ProgramState } from "./ProgramMonitor";

/** A stalled follower shows "Buffering" only after this, so ordinary seeks don't show it. */
/** How near the preview has to be to the picture it takes over from, and how long that may take. */
const SAME_MOMENT_S = 0.25;
const HAND_OVER_MS = 3000;
export const BUFFERING_DELAY_MS = 300;

export interface VideoEvents {
  /** Element mounted (el) or unmounted (null). The callback per recording is stable across renders. */
  register: (recId: string, el: HTMLVideoElement | null) => void;
  /** The same for a recording played from its own files. */
  registerOriginal: (recId: string, player: FollowerVideo | null) => void;
  /** A follower finished a seek. */
  onSeeked: (recId: string) => void;
}

/** `failed`: a recording's own files, beside its preview */
const ownKey = (recId: string) => `own:${recId}`;

/** Slate for the active recording when it has no playable proxy, by cause. */
function proxySlate(b: CoverageBlock): string {
  if (b.gone) return "The file was moved or deleted.";
  if (b.offline) return "Offline. Connect the drive.";
  if (b.proxyJob === "running" || b.proxyJob === "queued") return "The preview is still being made. It plays when it's ready.";
  if (b.proxyJob === "failed") return "Couldn't make the preview. Try again from the jobs list.";
  return "No preview yet.";
}

interface TileProps {
  lane: LaneInfo;
  projectId: string;
  sync: Record<string, SyncResult>;
  /** Recording under the playhead, null when the camera has no footage there. */
  activeRec: string | null;
  outputAspect: number;
  selected: boolean;
  maximised: boolean;
  /** Cameras hidden while this one is maximised. */
  hiddenCount: number;
  hidden: boolean;
  /** Program mode: the tile stays mounted and playing; `onAir` decides whether it is seen */
  program: boolean;
  onAir: boolean;
  chip: CamChipInfo | null;
  /** its column in the Cameras grid ("1 / span 2"); a string, so the memo holds between renders */
  gridColumn?: string;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  events: VideoEvents;
  /** the program's effects writer: this tile's picture registers with it */
  fx?: ProgramFx;
  /** Focus target after a restore. */
  selectRef: (camId: string, el: HTMLButtonElement | null) => void;
}

/** One camera. Memoised (audit U4): it renders when its own recording, its on-air state or its lane changes, not when another camera's does. */
const CameraTile = memo(function CameraTile(p: TileProps) {
  const { lane, projectId, sync, activeRec, outputAspect, selected, maximised, hiddenCount, hidden, program, onAir, chip, gridColumn, onSelect, onToggleMax, events } = p;
  const style = useMemo<CSSProperties | undefined>(() => (gridColumn ? { gridColumn } : undefined), [gridColumn]);
  const { camera, blocks, badge } = lane;
  const name = `${camera.label}, ${roleLabel(camera.role)}`;
  const [stalled, setStalled] = useState(false);
  const [seeking, setSeeking] = useState(false);
  /** what couldn't be played: a recording's preview by its id, its own files by `ownKey` */
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  /** recordings with a picture to show */
  const [ready, setReady] = useState<ReadonlySet<string>>(new Set());
  const [tries, setTries] = useState(0);
  const colours = useContext(LiveColourContext);
  const aims = useContext(AimContext);
  const viewOf = (recId: string) => {
    const r = camera.recordings.find((x) => x.id === recId);
    return r && aims ? aims.looks(camera, r) : viewOf360(r);
  };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const els = useRef(new Map<string, HTMLVideoElement>());
  // effects write straight to these (never through state); the wrapper is always there, so a mode switch never remounts a video
  const fxBox = useRef<HTMLDivElement>(null);
  const { fx } = p;
  const camId = camera.id;
  useEffect(() => {
    if (!fx || !fxBox.current) return;
    fx.register(camId, { box: fxBox.current });
    return () => fx.register(camId, null);
  }, [fx, camId]);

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
  const stallSoon = () => {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      setStalled(true);
    }, BUFFERING_DELAY_MS);
  };
  useEffect(() => clearStall, [clearStall]);
  useEffect(() => {
    clearStall();
    setSeeking(false);
  }, [activeRec, clearStall]);

  const markReady = useCallback((recId: string) => setReady((cur) => (cur.has(recId) ? cur : new Set(cur).add(recId))), []);
  // a preview that comes in while the recording's own files play: they stay up until it has the same moment to show
  const own = useRef<{ recId: string; player: FollowerVideo } | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const handOver = (recId: string, el: HTMLVideoElement) => {
    if (own.current?.recId !== recId || el.seeking || el.readyState < 2) return;
    if (Math.abs(el.currentTime - own.current.player.currentTime) < SAME_MOMENT_S) setHeld(null);
  };
  const without = (id: string) => (cur: ReadonlySet<string>) => new Set([...cur].filter((x) => x !== id && x !== ownKey(id)));
  const active = blocks.find((b) => b.recId === activeRec) ?? null;
  /** the recording under the playhead has a picture to play: its preview, or its own files */
  const ownBad = !!active && failed.has(ownKey(active.recId));
  const plays = !!active && (active.hasProxy || (active.original && !ownBad));
  const loading = useSlowLoad(plays && !failed.has(active.recId) && !ready.has(active.recId), `${activeRec}:${tries}`);
  const showOwn = !!active && !ownBad && (active.original || held === active.recId);
  const handing = showOwn && !active?.original;
  useEffect(() => {
    if (!handing) return;
    const t = setTimeout(() => setHeld(null), HAND_OVER_MS); // moved or paused meanwhile: the preview has it from here
    return () => clearTimeout(t);
  }, [handing]);
  const rec = camera.recordings.find((r) => r.id === (active?.recId ?? blocks[0]?.recId)) ?? camera.recordings[0];
  const aspect = parseAspect(rec?.media[0]?.aspect_label ?? "");
  const guide = aspect ? cropGuide(aspect, outputAspect) : null;
  const readoutSync = rec ? sync[rec.id] : undefined;

  let slate: string | null = null;
  let retry: (() => void) | null = null;
  let ownFailed = false;
  if (!blocks.length) slate = Object.values(lane.unsyncedStatus).includes("running") ? "Syncing…" : "Not synced";
  else if (!active) slate = "No footage here";
  else if (!plays && !active.hasProxy) {
    // its own file was tried: said unless a preview is on its way to take over
    ownFailed = active.original && active.proxyJob !== "running" && active.proxyJob !== "queued";
    slate = ownFailed ? "Couldn't play the original file." : proxySlate(active);
  }
  else if (failed.has(active.recId)) {
    slate = "Couldn't load the preview.";
  } else if (loading) slate = loading === "slow" ? "The preview is taking long to load." : "Loading the preview…";
  else if (stalled) slate = "Buffering";
  if (active && (ownFailed || (active.hasProxy && failed.has(active.recId)) || loading === "slow")) {
    const id = active.recId;
    retry = () => {
      setFailed(without(id));
      setReady(without(id));
      setTries((n) => n + 1);
      els.current.get(id)?.load();
    };
  }

  return (
    <div
      className={`tile${selected ? " selected" : ""}${maximised ? " max" : ""}${seeking ? " seeking" : ""}${program && onAir ? " on-air" : ""}`}
      // visibility, never hidden / display: the follower keeps playing, so a switch needs no seek
      style={program ? (onAir ? undefined : { visibility: "hidden" }) : style}
      hidden={hidden}
      data-testid={`tile-${camera.id}`}
    >
      <div className="tile-box">
        <div className="program-fx" ref={fxBox}>
        {blocks
          .filter((b) => b.hasProxy)
          .map((b) => (
            <Fragment key={b.recId}>
            <video
              ref={refFor(b.recId)}
              data-camera={camera.id}
              src={api.proxyUrl(projectId, b.recId)}
              muted
              playsInline
              preload={b.recId === activeRec ? "auto" : "metadata"}
              aria-label={name}
              hidden={b.recId !== activeRec || failed.has(b.recId)}
              onWaiting={() => {
                if (b.recId === activeRec) stallSoon();
              }}
              onLoadedData={() => markReady(b.recId)}
              onTimeUpdate={(e) => handOver(b.recId, e.currentTarget)}
              onPlaying={() => {
                markReady(b.recId);
                clearStall();
              }}
              onCanPlay={() => {
                markReady(b.recId);
                clearStall();
              }}
              onSeeking={() => b.recId === activeRec && setSeeking(true)}
              onSeeked={(e) => {
                handOver(b.recId, e.currentTarget);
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
            <ColourCanvas cube={colours[b.recId]?.preview ?? null} spans={colours[b.recId]?.spans} before={colours[b.recId]?.before?.preview} draft={colours[b.recId]?.before && `${b.recId}:preview`} camera={camera.id} hidden={b.recId !== activeRec || failed.has(b.recId)} view={viewOf(b.recId)} still={viewOf360(camera.recordings.find((x) => x.id === b.recId))} />
            </Fragment>
          ))}
        {/* only the one under the playhead: these are big files, and a browser opens six at a time */}
        {active && showOwn && (
          <OriginalVideo
            key={`original-${active.recId}-${tries}`}
            projectId={projectId}
            recording={camera.recordings.find((r) => r.id === active.recId)!}
            cube={colours[active.recId]?.original ?? null}
            spans={colours[active.recId]?.spans}
            before={colours[active.recId]?.before?.original}
            camera={camera.id}
            label={name}
            onPlayer={(pl) => {
              own.current = pl && { recId: active.recId, player: pl };
              if (pl) setHeld(active.recId);
              eventsRef.current.registerOriginal(active.recId, pl);
            }}
            onReady={() => {
              markReady(active.recId);
              clearStall();
            }}
            onPlaying={clearStall}
            onWaiting={() => stallSoon()}
            onSeeking={() => setSeeking(true)}
            onSeeked={() => {
              setSeeking(false);
              clearStall();
              eventsRef.current.onSeeked(active.recId);
            }}
            onError={() => {
              setSeeking(false);
              setFailed((cur) => new Set(cur).add(ownKey(active.recId)));
            }}
          />
        )}
        </div>
        {guide && !slate && <span className="crop-guide" style={{ width: `${guide.w}%`, height: `${guide.h}%` }} aria-hidden="true" />}
        {!program && (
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
        )}
        {slate && (
          <div className="slate">
            <span>
              {slate}
              {retry && (
                <>
                  {" "}
                  <button type="button" className="btn ghost inline-btn" onClick={retry}>
                    Try again
                  </button>
                </>
              )}
            </span>
          </div>
        )}
        {!program && (
        <div className="tile-cap">
          <div className="row">
            {chip && <CamChip n={chip.n} color={chip.color} reuse={chip.reuse} />}
            <span className="clamp tile-cap-name" title={`${camera.label} · ${roleLabel(camera.role)}`}>{`${camera.label} · ${roleLabel(camera.role)}`}</span>
            {badge && <span className={`badge ${statusClass(badge)}`}>{statusLabel(badge)}</span>}
          </div>
          {readoutSync && blocks.length > 0 && <div className="tile-readout">{syncReadout(readoutSync)}</div>}
          {active?.reason && <div className="tile-reason">{active.reason}</div>}
        </div>
        )}
        {!program && (
        <div className="tile-tools">
          {maximised && hiddenCount > 0 && <span className="badge offline">{`${hiddenCount} ${hiddenCount === 1 ? "camera" : "cameras"} hidden`}</span>}
          {maximised ? (
            <button type="button" className="btn ghost" onClick={() => onToggleMax(camera.id)}>
              Restore · Esc
            </button>
          ) : (
            <button type="button" className="btn ghost tile-max" aria-label={`Maximize ${camera.label}`} onClick={() => onToggleMax(camera.id)}>
              <Icon name="fit" />
            </button>
          )}
        </div>
        )}
      </div>
    </div>
  );
});

interface Props {
  lanes: LaneInfo[];
  projectId: string;
  sync: Record<string, SyncResult>;
  /** camera id -> recording under the playhead */
  active: Record<string, string | null>;
  outputAspect: number;
  selectedCam: string | null;
  maximised: string | null;
  onSelect: (camId: string) => void;
  onToggleMax: (camId: string) => void;
  events: VideoEvents;
  /** "cameras" (default): as before. "program": every tile stacked in one cell, the shot at the playhead decides which is visible. */
  mode?: "program" | "cameras";
  /** the program at the playhead (Program mode) */
  program?: ProgramState | null;
  /** camera id -> chip, once an edit exists */
  chips?: Record<string, CamChipInfo>;
  /** the program's effects writer (Program mode); Cameras mode never shows effects */
  fx?: ProgramFx;
  /** the Effects in preview switch is off while the edit has effects: the caption says so */
  effectsOff?: boolean;
  /** the picture's opacity while the Export step plays its intro or outro (fading from black); null: full */
  opacity?: number | null;
  /** Program mode: drawn over the picture, under the caption (a clip's vertical window); it never zooms */
  overlay?: ReactNode;
}

/** Every camera at once: 1–3 in a row, 4 as 2×2, 5 as 3 + 2. A tile can be maximised (button, double-click or ↵). */
function VideoGrid({ lanes, projectId, sync, active, outputAspect, selectedCam, maximised, onSelect, onToggleMax, events, mode = "cameras", program = null, chips, fx, effectsOff = false, opacity = null, overlay = null }: Props) {
  const isProgram = mode === "program";
  const max = !isProgram && maximised && lanes.some((l) => l.camera.id === maximised) ? maximised : null;
  const layout = gridLayout(max || isProgram ? 1 : lanes.length);
  const fading = opacity !== null;
  const style = { "--cols": layout.cols, "--rows": layout.rows, ...(fading ? { "--picture-opacity": opacity } : {}) } as CSSProperties;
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
    <section className={`video-grid${isProgram ? " program" : ""}${fading ? " fading" : ""}`} style={style} aria-label={isProgram ? "Program" : "Cameras"}>
      {lanes.map((l) => {
        const hidden = max !== null && l.camera.id !== max;
        const cell = hidden || isProgram ? undefined : layout.cells[shown++];
        return (
          <CameraTile
            key={l.camera.id}
            lane={l}
            projectId={projectId}
            sync={sync}
            activeRec={active[l.camera.id] ?? null}
            outputAspect={outputAspect}
            selected={l.camera.id === selectedCam}
            maximised={l.camera.id === max}
            hiddenCount={lanes.length - 1}
            hidden={hidden}
            program={isProgram}
            onAir={program?.cameraId === l.camera.id}
            chip={chips?.[l.camera.id] ?? null}
            gridColumn={cell ? `${cell.col} / span 2` : undefined}
            onSelect={onSelect}
            onToggleMax={onToggleMax}
            events={events}
            fx={fx}
            selectRef={selectRef}
          />
        );
      })}
      {isProgram && overlay}
      {isProgram && program && <ProgramOverlay state={program} effectsOff={effectsOff} projectId={projectId} still={program.still && lanes.flatMap((l) => l.camera.recordings).find((r) => r.id === program.still!.recId)} />}
    </section>
  );
}

export default memo(VideoGrid);

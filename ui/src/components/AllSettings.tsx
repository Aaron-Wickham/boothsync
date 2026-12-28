/**
 * All settings: every setting of the saved video, over the whole window. Presets on the left, a real frame of the video
 * in the middle (drawn by the code that saves it), the settings on the right. Everything is kept as it is changed, so
 * Esc and Done are the same.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { VideoFor } from "../api/types";
import { useDialogFocus } from "../lib/dialog";
import { clock } from "../lib/exportPanel";
import type { ExportVideo } from "../lib/useExportVideo";
import { useRecipeHistory, type FileHistory } from "../lib/useRecipeHistory";
import { withBox } from "../lib/watermark";
import { TEST, type Renders } from "../lib/useRenders";
import { useVideoFrame } from "../lib/useVideoFrame";
import "../styles/all-settings.css";
import { Button } from "../ui/Button";
import { useLayer } from "../ui/layers";
import { Segmented } from "../ui/Segmented";
import { Skeleton } from "../ui/Skeleton";
import { Slider } from "../ui/Slider";
import { RenderStatus } from "./ExportPanelOut";
import { MarkPlacer } from "./MarkPlacer";
import { PresetLibrary, VideoLoadFailed, VideoSummary } from "./VideoPresets";
import { VideoSettings } from "./VideoSettings";

export interface AllSettingsProps {
  projectId: string;
  which: VideoFor;
  /** what is being saved: the set's name, "All your clips" */
  name: string;
  /** the clip whose frames show */
  clipId?: string;
  /** seconds the video in the picture lasts */
  length: number;
  /** seconds into it to start looking at */
  start?: number;
  video: ExportVideo;
  renders: Renders;
  onReveal: (path: string) => void;
  onClose: () => void;
  disabled?: boolean;
  /** the file's name and folder */
  file?: ReactNode;
  /** the same two as they are, for undo */
  saves?: FileHistory;
}

type Zoom = "fit" | "full";

export function AllSettings({ projectId, which, name, clipId, length, start, video, renders, onReveal, onClose, disabled, file, saves }: AllSettingsProps) {
  const root = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDialogFocus(root);
  useLayer(true, onClose, true);
  const { view, recipe } = video;
  useRecipeHistory(video, saves);
  const done = () => {
    const wrong = root.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (wrong) wrong.focus();
    else onClose();
  };
  return createPortal(
    <div ref={root} className="all-settings" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="all-head">
        <h2 id={titleId}>All settings</h2>
        <span className="t-label all-name" title={name}>
          {name}
        </span>
        <Button variant="primary" onClick={done}>
          Done
        </Button>
      </header>
      {video.failed ? (
        <div className="all-failed">
          <VideoLoadFailed video={video} />
        </div>
      ) : !view || !recipe ? (
        <>
          <Skeleton height={320} />
          <Skeleton height={320} />
          <Skeleton height={320} />
        </>
      ) : (
        <>
          <div className="all-presets">
            <PresetLibrary video={video} disabled={disabled} />
          </div>
          <Stage projectId={projectId} which={which} clipId={clipId} length={length} start={start} video={video} renders={renders} onReveal={onReveal} disabled={disabled} />
          <div className="all-controls">
            <div className="all-scroll">
              <VideoSettings projectId={projectId} video={video} view={view} recipe={recipe} oneFile={view.seconds > 0 ? (view.bytes * length) / view.seconds : view.bytes} disabled={disabled} file={file} />
            </div>
            <footer className="all-foot">
              <VideoSummary video={video} />
            </footer>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

function Stage({ projectId, which, clipId, length, start, video, renders, onReveal, disabled }: Omit<AllSettingsProps, "name" | "onClose" | "file" | "saves">) {
  const { made } = video.view!;
  const view = video.view!;
  const recipe = video.recipe!;
  const mark = video.recipe?.watermark?.on ? video.recipe.watermark : null;
  const stage = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(() => Math.min(Math.max(0, start ?? length / 3), Math.max(0, length - 0.1)));
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [wide, setWide] = useState(0);
  const dots = window.devicePixelRatio || 1;
  useEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const look = new ResizeObserver(([e]) => setWide(e.contentRect.width));
    look.observe(el);
    return () => look.disconnect();
  }, []);
  // small enough to come quickly, sharp enough for this screen; in steps, so a resize doesn't draw it again and again
  const w = Math.min(made.w, Math.max(320, Math.ceil(((wide || 960) * dots) / 320) * 320));
  // only what changes the picture draws it again: its size and format's shape, not its bitrate or sound. To fit, the
  // watermark is laid over here, where it can be dragged; at 100% it is in the picture, as it is saved
  const key = length > 0 ? `${made.w}x${made.h}@${made.fps}${recipe.fit ? " fit" : ""}${view.framed ?? ""}${zoom === "full" && mark ? JSON.stringify([view.watermark, mark.opacity, mark.image]) : ""}` : null;
  const frame = useVideoFrame(projectId, { which, clipId, t, w: zoom === "fit" ? w : undefined, mark: zoom === "full" }, key);
  useEffect(() => {
    const el = stage.current;
    if (el && zoom === "full") el.scrollTo?.((el.scrollWidth - el.clientWidth) / 2, (el.scrollHeight - el.clientHeight) / 2);
  }, [zoom, frame.shown]);
  const fit = { aspectRatio: `${made.w} / ${made.h}`, width: `min(100cqw, 100cqh * ${made.w / made.h})` };
  const test = renders.state(TEST);
  const testing = test.starting || renders.active(TEST);
  return (
    <div className="all-middle">
      <div ref={stage} className="all-stage" data-zoom={zoom} aria-busy={!!frame.next || undefined} {...(zoom === "full" && { tabIndex: 0, role: "region", "aria-label": "The frame at full size" })}>
        {length <= 0 ? (
          <p className="t-label">No video to show yet.</p>
        ) : (
          <>
            {frame.failed && !frame.next && (
              <p className="t-label" role="status">
                {frame.failed}
              </p>
            )}
            {!frame.shown && !(frame.failed && !frame.next) && <span className="skeleton all-frame-wait" style={fit} role="status" aria-label="Drawing the frame" />}
            <div className="all-frame" hidden={!frame.shown} style={zoom === "fit" ? fit : { width: made.w / dots }}>
              {/* the same element from loading to showing: a picture the engine marks no-store is never asked for twice */}
              {[frame.shown, frame.next].map(
                (src, i) => src && <img key={src} src={src} hidden={i === 1} alt={`The video at ${clock(t)}`} onLoad={() => frame.loaded(src)} onError={() => frame.broken(src)} />,
              )}
              {zoom === "fit" && mark && frame.shown && (
                <MarkPlacer mark={mark} view={view} disabled={disabled} onPlace={(b) => video.change((r) => (r.watermark ? { ...r, watermark: withBox(r.watermark, b, made, view.shape) } : r))} />
              )}
            </div>
          </>
        )}
      </div>
      <div className="all-bar">
        <span className="t-data">{clock(t)}</span>
        <Slider label="Moment in the video" value={t} max={Math.max(0.1, length - 0.1)} text={clock(t)} disabled={length <= 0} onChange={setT} />
        <span className="t-data">{clock(length)}</span>
        <Segmented<Zoom> label="Zoom" value={zoom} onChange={setZoom} options={[{ value: "fit", label: "Fit" }, { value: "full", label: "100%", title: "Every pixel of the video, to judge how sharp it is" }]} />
        <Button busy={testing} busyLabel="Testing…" disabled={disabled || length <= 0 || !!video.view!.off || video.waiting} title="Saves the 10 seconds from here with these settings, to judge the quality" onClick={() => void renders.test({ for: which, clip_id: clipId, t: Math.round(t * 1000) / 1000 })}>
          Test 10 seconds
        </Button>
      </div>
      <RenderStatus projectId={projectId} state={test} onCancel={() => renders.cancel(TEST)} onReveal={onReveal} label="Saving the test" />
    </div>
  );
}

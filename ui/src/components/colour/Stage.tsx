/** Around the picture on the Colour step: the scopes, what the picture shows, and every camera at the same moment. */
import { useCallback, useEffect, useRef, type PointerEvent } from "react";
import type { CameraColour, Camera } from "../../api/types";
import { pictureOf, shownNow } from "../../lib/grading";
import { filmedAt, readGraded, type Compare } from "../../lib/liveColour";
import { usePlayheadSelect, type PlayheadStore } from "../../lib/playhead";
import type { ColourStage, Picking, Shaping } from "../../lib/useColourStage";
import { useLayer } from "../../ui/layers";
import { useToast } from "../../ui/Toast";
import { Button } from "../../ui/Button";
import { Segmented } from "../../ui/Segmented";
import CamChip from "../CamChip";
import { AreaShape } from "./AreaShape";
import { Scopes } from "./Scopes";

/** width of the copy the scopes read */
const READ_W = 240;
const TILE_W = 384;
const EVERY_MS = 125;
const LATE_MS = 40;
const REST_MS = 1000;

/** The graded picture on screen, small and without the clipping stripes or the split. */
function useShownPicture(): () => HTMLCanvasElement | null {
  const copy = useRef<CanvasRenderingContext2D | null>(null);
  return useCallback(() => {
    const on = shownNow();
    if (!on || on.canvas.width < 2) return null;
    copy.current ??= document.createElement("canvas").getContext("2d", { alpha: false, willReadFrequently: true });
    const c = copy.current;
    if (!c) return null;
    const h = Math.max(1, Math.round((READ_W * on.canvas.height) / on.canvas.width));
    if (c.canvas.width !== READ_W || c.canvas.height !== h) Object.assign(c.canvas, { width: READ_W, height: h });
    return readGraded(on.canvas, c) ? c.canvas : null;
  }, []);
}

export function StageScopes() {
  return <Scopes picture={useShownPicture()} />;
}

export interface StageCamera {
  camera: Camera;
  n: number | null;
  color: string;
  reuse: boolean;
  colour: CameraColour | undefined;
}

const filmed = (c: CameraColour | undefined) => (!c ? "" : (c.name ?? (c.profile === "hdr_hlg" || c.profile === "hdr_pq" ? "HDR" : c.profile === "graded" ? "Graded" : "Normal")));

/** Every camera at this moment, live. Press one to grade it. `airAt`: the camera that is large at a time. */
export function StageCameras({ cameras, playhead, airAt, onPick }: { cameras: StageCamera[]; playhead: PlayheadStore; airAt: (t: number) => string | null; onPick: (id: string) => void }) {
  const on = usePlayheadSelect(playhead, airAt);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    let frame = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      // the page misses frames: the small pictures wait, not the large one
      if (frame && now - frame > LATE_MS) last = now + REST_MS;
      frame = now;
      if (now - last < EVERY_MS) return;
      last = now;
      for (const c of box.current?.querySelectorAll("canvas") ?? []) {
        const from = pictureOf(c.dataset.camera!);
        const onto = from && c.getContext("2d", { alpha: false });
        const h = from ? Math.round((TILE_W * from.canvas.height) / from.canvas.width) : 0;
        if (from && onto && from.canvas.width > 1) {
          if (c.height !== h) c.height = h;
          c.style.visibility = readGraded(from.canvas, onto) ? "" : "hidden";
        } else c.style.visibility = "hidden";
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="stage-cams" ref={box} role="group" aria-label="Cameras">
      {cameras.map(({ camera, n, color, reuse, colour }) => (
        <button key={camera.id} type="button" className="stage-cam" aria-pressed={camera.id === on} title={`Grade ${camera.label}${n ? ` (${n})` : ""}`} onClick={() => onPick(camera.id)}>
          <span className="stage-cam-pic">
            <canvas data-camera={camera.id} width={TILE_W} height={216} aria-hidden="true" />
          </span>
          <span className="stage-cam-name">
            <CamChip n={n} color={color} reuse={reuse} />
            <span>{camera.label}</span>
          </span>
          <span className="t-caption">{filmed(colour)}</span>
        </button>
      ))}
    </div>
  );
}

/** Where in the video's own picture a press is (0 to 1), or null beside it. */
export function spotIn(box: { left: number; top: number; width: number; height: number }, video: { w: number; h: number }, x: number, y: number): [number, number] | null {
  const k = Math.min(box.width / video.w, box.height / video.h);
  const at: [number, number] = [(x - box.left - (box.width - video.w * k) / 2) / (video.w * k), (y - box.top - (box.height - video.h * k) / 2) / (video.h * k)];
  return at.every((v) => v >= 0 && v <= 1) ? at : null;
}

/** Over the picture: whose it is, the split's line, and the layer that takes a pick. */
export function StageOver({ playhead, airAt, cameras, showing, picking, onPickEnd, shaping }: {
  playhead: PlayheadStore;
  airAt: (t: number) => string | null;
  cameras: StageCamera[];
  showing: Compare;
  picking: Picking | null;
  onPickEnd: () => void;
  shaping: Shaping | null;
}) {
  const on = usePlayheadSelect(playhead, airAt);
  const cam = cameras.find((c) => c.camera.id === on);
  return (
    <div className="stage-over">
      {showing === "split" ? (
        <>
          <span className="stage-line" />
          <span className="stage-cap">Before</span>
          <span className="stage-cap right">After</span>
        </>
      ) : (
        cam && <span className="stage-cap">{showing === "before" ? `Before, ${cam.camera.label}` : cam.camera.label}</span>
      )}
      {shaping && !picking && showing !== "before" && <AreaShape {...shaping} />}
      {picking && <PickLayer picking={picking} onEnd={onPickEnd} />}
    </div>
  );
}

function PickLayer({ picking, onEnd }: { picking: Picking; onEnd: () => void }) {
  const toast = useToast();
  useLayer(true, onEnd);
  const pick = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const now = shownNow();
    const video = now?.canvas.previousElementSibling;
    if (!now || !(video instanceof HTMLVideoElement) || !video.videoWidth) return void toast("There's no picture here to pick from.");
    const at = spotIn(video.getBoundingClientRect(), { w: video.videoWidth, h: video.videoHeight }, e.clientX, e.clientY);
    if (!at) return;
    const rgb = filmedAt(video, ...at);
    if (!rgb) return void toast("Couldn't read the picture. Try again.");
    onEnd();
    picking.done({ rec: now.rec, of: now.of, rgb });
  };
  return (
    <div className="stage-pick" onPointerDown={pick}>
      <span className="stage-pick-say" role="status">
        {picking.what === "white" ? "Click something white or grey" : "Click the colour to change"}
      </span>
    </div>
  );
}

const COMPARE = [
  { value: "after" as const, label: "After", title: "The picture as graded" },
  { value: "before" as const, label: "Before", title: "As it was filmed (hold B)", keyShortcuts: "B" },
  { value: "split" as const, label: "Split", title: "Before on the left, after on the right" },
];

/** In the bar under the picture. */
export function StageBar({ stage }: { stage: ColourStage }) {
  return (
    <div className="stage-bar">
      <Segmented<Compare> label="Compare" size="sm" options={COMPARE} value={stage.showing} onChange={stage.setCompare} />
      <Button size="sm" variant="ghost" className="stage-warn" aria-pressed={stage.warn} title="Stripes over parts that are pure white or pure black" onClick={() => stage.setWarn(!stage.warn)}>
        Warn on clipping
      </Button>
    </div>
  );
}

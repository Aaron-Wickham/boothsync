/** Around the picture on the Colour step: the scopes, what the picture shows, and every camera at the same moment. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from "react";
import type { CameraColour, Camera } from "../../api/types";
import { pictureOf, shownNow } from "../../lib/grading";
import { filmedAt, readGraded, type Compare } from "../../lib/liveColour";
import { usePlayheadSelect, type PlayheadStore } from "../../lib/playhead";
import { stageFit, type StageFit, type StageTier } from "../../lib/stageFit";
import { activeBlock, type CoverageBlock } from "../../lib/timeline";
import type { ColourStage, Picking, Shaping } from "../../lib/useColourStage";
import { useLayer } from "../../ui/layers";
import { useToast } from "../../ui/Toast";
import { Segmented } from "../../ui/Segmented";
import { Switch } from "../../ui/Switch";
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
  /** where it has footage */
  blocks: CoverageBlock[];
}

const filmed = (c: CameraColour | undefined) => (!c ? "" : (c.name ?? (c.profile === "hdr_hlg" || c.profile === "hdr_pq" ? "HDR" : c.profile === "graded" ? "Graded" : "Normal")));

/** Can this camera show a picture at `t`: footage there, with a preview or its own files to play? */
const picturedAt = (c: StageCamera, t: number) => {
  const b = activeBlock(c.blocks, t);
  return !!b && (b.hasProxy || b.original);
};

type Fit = { tier: Exclude<StageTier, StageFit["tier"]> } | StageFit;
const FULL: Fit = { tier: "full" };
const sameFit = (a: Fit, b: Fit) => a.tier === b.tier && (!("cols" in a) || !("cols" in b) || (a.cols === b.cols && a.w === b.w && a.h === b.h));

/**
 * The most each tile can show with every camera in sight. Names wrap, so the two tiers with a name are
 * measured, on a copy off-screen: measuring the tiles themselves would flip between tiers. `words`: what they say.
 */
function useStageFit(box: RefObject<HTMLDivElement | null>, n: number, words: string): Fit {
  const [fit, setFit] = useState<Fit>(FULL);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    let natural: { w: number; full: number; named: number } | null = null;
    const heights = (w: number) => {
      if (natural?.w === w) return natural;
      const copy = el.cloneNode(true) as HTMLElement;
      copy.classList.add("measure");
      copy.querySelector(".stage-cam-more")?.remove();
      copy.setAttribute("aria-hidden", "true");
      copy.style.width = `${w}px`;
      el.parentElement!.append(copy);
      const as = (tier: StageTier) => {
        copy.dataset.tier = tier;
        return copy.offsetHeight;
      };
      natural = { w, full: as("full"), named: as("named") };
      copy.remove();
      return natural;
    };
    const measure = () => {
      const { offsetWidth: w, offsetHeight: h } = el;
      if (!w || !h) return; // not on screen
      const { full, named } = heights(w);
      const next: Fit = full <= h ? FULL : named <= h ? { tier: "named" } : stageFit(n, w - PAD.w, h - PAD.h);
      setFit((cur) => (sameFit(cur, next) ? cur : next));
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [box, n, words]);
  return fit;
}
/** the column's own padding (.stage-cams), both sides together */
const PAD = { w: 4, h: 14 };

/** Every camera at this moment, live. Press one to grade it. `airAt`: the camera that is large at a time. */
export function StageCameras({ cameras, playhead, airAt, onPick }: { cameras: StageCamera[]; playhead: PlayheadStore; airAt: (t: number) => string | null; onPick: (id: string) => void }) {
  const on = usePlayheadSelect(playhead, airAt);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const dark = usePlayheadSelect(playhead, useCallback((t: number) => cameras.filter((c) => !picturedAt(c, t)).map((c) => c.camera.id).join("|"), [cameras])).split("|");
  const fit = useStageFit(box, cameras.length, cameras.map((c) => `${c.camera.label}\n${filmed(c.colour)}`).join("\n\n"));
  const scrolls = fit.tier === "overflow";
  const [below, setBelow] = useState(0);
  const count = useCallback(() => {
    const el = list.current;
    if (!el) return;
    const end = el.scrollTop + el.clientHeight + 1;
    setBelow([...el.querySelectorAll<HTMLElement>(".stage-cam")].filter((c) => c.offsetTop + c.offsetHeight > end).length);
  }, []);
  useLayoutEffect(() => {
    if (!scrolls) return;
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
    count();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(count) : null;
    if (list.current) ro?.observe(list.current);
    return () => ro?.disconnect();
  }, [scrolls, fit, on, count, cameras.length]);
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
    <div className="stage-cams" ref={box} role="group" aria-label="Cameras" data-tier={fit.tier} style={"cols" in fit ? ({ "--cols": fit.cols, "--tile-w": `${fit.w}px`, "--tile-h": `${fit.h}px`, "--tile-gap": `${fit.gap}px` } as CSSProperties) : undefined}>
      <div className="stage-cam-list" ref={list} onScroll={scrolls ? count : undefined}>
        {cameras.map(({ camera, n, color, reuse, colour }) => {
          const how = filmed(colour);
          return (
            <button
              key={camera.id}
              type="button"
              className="stage-cam"
              aria-pressed={camera.id === on}
              aria-label={[n, camera.label, how].filter(Boolean).join(" ")}
              title={[`Grade ${camera.label}${n ? ` (${n})` : ""}`, how, dark.includes(camera.id) && "no picture here"].filter(Boolean).join(" · ")}
              onClick={() => onPick(camera.id)}
            >
              <span className="stage-cam-pic">
                <canvas data-camera={camera.id} width={TILE_W} height={216} aria-hidden="true" />
                {dark.includes(camera.id) && <span className="stage-cam-none" aria-hidden="true">No picture</span>}
              </span>
              <span className="stage-cam-name">
                <CamChip n={n} color={color} reuse={reuse} />
                <span>{camera.label}</span>
              </span>
              <span className="t-caption">{how}</span>
            </button>
          );
        })}
      </div>
      {scrolls && (
        <p className="stage-cam-more t-caption" role="status">
          {below > 0 && `${below} more below`}
        </p>
      )}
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
        cam && <span className="stage-cap"><span>{showing === "before" ? `Before, ${cam.camera.label}` : cam.camera.label}</span></span>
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
        {picking.what === "white" ? "Click something white or gray" : "Click the color to change"}
      </span>
    </div>
  );
}

const COMPARE = [
  { value: "after" as const, label: "After", title: "The picture as graded" },
  { value: "before" as const, label: "Before", title: "As it was filmed (hold B)", keyShortcuts: "B" },
  { value: "split" as const, label: "Split", title: "Before on the left, after on the right" },
];

/** In the View menu, on Color. */
export const ClippingSwitch = ({ stage }: { stage: ColourStage }) => (
  <Switch label="Warn on clipping" title="Stripes over parts that are pure white or pure black" checked={stage.warn} onChange={() => stage.setWarn(!stage.warn)} />
);

/** In the bar under the picture. */
export function StageBar({ stage }: { stage: ColourStage }) {
  return (
    <div className="stage-bar">
      <Segmented<Compare> label="Compare" size="sm" options={COMPARE} value={stage.showing} onChange={stage.setCompare} />
    </div>
  );
}

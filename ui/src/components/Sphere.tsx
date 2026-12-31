/** A 360 camera's pictures: the whole of what it saw as a strip with each angle's frame on it, and an angle cut out of it. */
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { api } from "../api/client";
import type { Camera, SphereView } from "../api/types";
import { paintStill } from "../lib/liveColour";
import { outline, seenFrom360 } from "../lib/sphere";
import { useCanvasSize } from "./CheckPointStrip";
import { TilePicture } from "./CameraTiles";

/** The address of everything the camera saw; null until there is footage. */
export function sphereSrc(projectId: string, lead: Camera): string | null {
  const ready = lead.recordings.filter((r) => r.proxy_path || seenFrom360(r));
  return ready.length ? api.sphereUrl(projectId, lead.id, ready.map((r) => r.id).join(".")) : null;
}

/** That picture, loaded: every angle of it is painted from the one. */
export function useSphereImage(src: string | null): HTMLImageElement | null {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    setImage(null);
    if (!src) return;
    const img = new Image();
    img.onload = () => setImage(img);
    img.src = src;
    return () => void (img.onload = null);
  }, [src]);
  return image;
}

export interface StripAngle {
  id: string;
  view: SphereView;
  /** a CSS color */
  color: string;
}

/** Everything the camera saw, with a frame for each angle in its camera's color. `onLook`: pressed or dragged there, in parts of its width and height. */
export function SphereStrip({ src, angles, selected, aspect = 16 / 9, onLook }: { src: string | null; angles: StripAngle[]; selected?: string; aspect?: number; onLook?: (e: PointerEvent<HTMLDivElement>) => void }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <div className="sphere-strip" role="img" aria-label="Everything the camera saw" title={onLook ? "Press where it should look" : undefined} data-aims={onLook ? true : undefined} onPointerDown={onLook}>
      {src && broken !== src && <img src={src} alt="" draggable={false} onError={() => setBroken(src)} />}
      <svg viewBox="0 0 360 100" preserveAspectRatio="none" aria-hidden="true">
        {angles.map((a) => (
          <path key={a.id} d={outline(a.view, aspect)} style={{ stroke: a.color }} data-on={a.id === selected || undefined} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
    </div>
  );
}

/** One angle, painted out of the strip's picture as it is aimed. The engine's own picture where it can't be painted. */
export function AnglePicture({ projectId, camera, image, view }: { projectId: string; camera: Camera; image: HTMLImageElement | null; view: SphereView }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const size = useCanvasSize(canvas);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !image) return;
    const dpr = window.devicePixelRatio || 1;
    const [w, h] = [Math.round(c.clientWidth * dpr), Math.round(c.clientHeight * dpr)];
    if (!w || !h) return;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    if (!paintStill(image, view, c)) setFailed(true);
  }, [image, view, size]);
  if (failed) return <TilePicture projectId={projectId} camera={camera} />;
  return <canvas ref={canvas} className="angle-picture" aria-hidden="true" />;
}

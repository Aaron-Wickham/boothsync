/** The picture of the <video> just before it, in normal colour (lib/liveColour). Nothing when the video has that already. */
import { useLayoutEffect, useRef } from "react";
import { colourVideo } from "../lib/liveColour";

export function ColourCanvas({ cube, hidden, camera }: { cube: string | null; hidden?: boolean; camera?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const on = cube !== null;
  // `cube` alone changing keeps the old colour up until the new one is drawn
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!cube || !ref.current || !(video instanceof HTMLVideoElement)) return;
    return colourVideo(video, ref.current, cube);
  }, [cube, hidden]);
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!on || !(video instanceof HTMLVideoElement)) return;
    return () => void (video.style.opacity = "");
  }, [on]);
  return on ? <canvas ref={ref} className="colour-canvas" data-camera={camera} hidden={hidden} aria-hidden="true" style={HIDDEN} /> : null;
}
const HIDDEN = { visibility: "hidden" } as const;

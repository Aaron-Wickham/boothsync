/** The picture of the <video> just before it, in its colour (lib/liveColour). Nothing when the video has that already. */
import { useLayoutEffect, useRef } from "react";
import { colourVideo } from "../lib/liveColour";

export function ColourCanvas({ cube, before, draft, hidden, camera }: {
  cube: string | null;
  /** on the Colour step: as filmed, and the name its unsaved grade goes by (`rec:of`) */
  before?: string | null;
  draft?: string;
  hidden?: boolean;
  camera?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const on = cube !== null;
  // `cube` alone changing keeps the old colour up until the new one is drawn
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!cube || !ref.current || !(video instanceof HTMLVideoElement)) return;
    return colourVideo(video, ref.current, cube, { before, draft });
  }, [cube, before, draft, hidden]);
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!on || !(video instanceof HTMLVideoElement)) return;
    return () => void (video.style.opacity = "");
  }, [on]);
  return on ? <canvas ref={ref} className="colour-canvas" data-camera={camera} data-draft={draft} hidden={hidden} aria-hidden="true" style={HIDDEN} /> : null;
}
const HIDDEN = { visibility: "hidden" } as const;

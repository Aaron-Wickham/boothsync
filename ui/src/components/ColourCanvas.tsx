/** The picture of the <video> just before it, in its colour (lib/liveColour). Nothing when the video has that already. */
import { useContext, useLayoutEffect, useRef } from "react";
import { ColourClockContext, colourVideo, type ColourSpan } from "../lib/liveColour";

export function ColourCanvas({ cube, spans, of = "preview", before, draft, hidden, camera }: {
  cube: string | null;
  /** where a section or a cut has another colour, and which of its tables is this picture's */
  spans?: ColourSpan[];
  of?: "preview" | "original";
  /** on the Colour step: as filmed, and the name its unsaved grade goes by (`rec:of`) */
  before?: string | null;
  draft?: string;
  hidden?: boolean;
  camera?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const on = cube !== null;
  const clock = useContext(ColourClockContext);
  // by value: the colour is read again on every change to the project
  const finer = spans?.length ? JSON.stringify(spans.map((s) => ({ start: s.start, end: s.end, url: s[of], ...(s.to && { to: s.to[of], over: s.over }) }))) : null;
  // `cube` alone changing keeps the old colour up until the new one is drawn
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!cube || !ref.current || !(video instanceof HTMLVideoElement)) return;
    return colourVideo(video, ref.current, cube, { before, draft, clock, spans: finer ? JSON.parse(finer) : undefined });
  }, [cube, finer, clock, before, draft, hidden]);
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!on || !(video instanceof HTMLVideoElement)) return;
    return () => void (video.style.opacity = "");
  }, [on]);
  return on ? <canvas ref={ref} className="colour-canvas" data-camera={camera} data-draft={draft} hidden={hidden} aria-hidden="true" style={HIDDEN} /> : null;
}
const HIDDEN = { visibility: "hidden" } as const;

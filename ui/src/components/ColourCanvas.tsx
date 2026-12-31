/** The picture of the <video> just before it, in its colour (lib/liveColour). Nothing when the video has that already. */
import { useContext, useLayoutEffect, useRef } from "react";
import type { SphereView } from "../api/types";
import { AS_IS, ColourClockContext, colourVideo, redrawView, showView, uncover, type ColourSpan, type Looks } from "../lib/liveColour";

export function ColourCanvas({ cube: own, spans, of = "preview", before, draft, hidden, camera, view = null, still }: {
  cube: string | null;
  /** where a section or a cut has another colour, and which of its tables is this picture's */
  spans?: ColourSpan[];
  of?: "preview" | "original";
  /** on the Colour step: as filmed, and the name its unsaved grade goes by (`rec:of`) */
  before?: string | null;
  draft?: string;
  hidden?: boolean;
  camera?: string;
  /** 360 footage: where it looks. Its picture is always drawn: the video holds the whole sphere */
  view?: Looks | null;
  /** its angle's own view, where that turns */
  still?: SphereView | null;
}) {
  const cube = own ?? (view ? AS_IS : null);
  const ref = useRef<HTMLCanvasElement>(null);
  const on = cube !== null;
  const clock = useContext(ColourClockContext);
  // by value: the colour is read again on every change to the project
  const finer = spans?.length ? JSON.stringify(spans.map((s) => ({ start: s.start, end: s.end, url: s[of], ...(s.to && { to: s.to[of], over: s.over }) }))) : null;
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!(video instanceof HTMLVideoElement)) return;
    showView(video, view, still);
    if (view && ref.current?.style.visibility === "hidden") uncover(video);
  }, [view, still, on]);
  // a cut that is aimed its own way starts on its first frame, not on the camera's next one
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!clock || typeof view !== "function" || !view.cut || !(video instanceof HTMLVideoElement)) return;
    const { cut } = view;
    let was = cut();
    return clock.subscribe(() => {
      const now = cut();
      if (now === was) return;
      was = now;
      redrawView(video);
    });
  }, [clock, view, on]);
  // `cube` alone changing keeps the old colour up until the new one is drawn
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!cube || !ref.current || !(video instanceof HTMLVideoElement)) return;
    return colourVideo(video, ref.current, cube, { before, draft, clock, spans: finer ? JSON.parse(finer) : undefined });
  }, [cube, finer, clock, before, draft, hidden]);
  useLayoutEffect(() => {
    const video = ref.current?.previousElementSibling;
    if (!on || !(video instanceof HTMLVideoElement)) return;
    return () => uncover(video);
  }, [on]);
  return on ? <canvas ref={ref} className="colour-canvas" data-camera={camera} data-draft={draft} hidden={hidden} aria-hidden="true" style={HIDDEN} /> : null;
}
const HIDDEN = { visibility: "hidden" } as const;

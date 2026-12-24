import type { TourStep } from "../ui/Tour";

/** The Clips tour: shown once, the first time a clip is open (its handles and framing are on screen); replayed from Help → Show the Clips tour. */
export const CLIPS_TOUR: TourStep[] = [
  { target: ".clip-head", title: "One clip, on its own", body: "Nothing here changes your full set. Esc goes back to your clips." },
  { target: ".clip-handles", title: "Length", body: "Drag either end to make the clip longer or shorter." },
  { target: ".framing-section", title: "Framing", body: "Drag the picture to move it. It counts for this camera in every clip." },
];

import type { TourStep } from "../ui/Tour";

/** The Clips tour: shown once, the first time a clip is open (its handles and framing are on screen); replayed from Help → Show the Clips tour. */
export const CLIPS_TOUR: TourStep[] = [
  { target: ".clips-panel", title: "Your clips", body: "Each clip is its own vertical edit. Esc goes back to the list." },
  { target: ".clip-handles", title: "Length", body: "Drag Start or End, or [ and ]." },
  { target: ".framing-section", title: "Framing", body: "Drag the window to frame this camera in every clip." },
];

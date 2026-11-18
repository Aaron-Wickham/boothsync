import type { TourStep } from "../ui/Tour";

/** The Clips tour: shown once, the first time a clip is open (its handles, framing and export are on screen); replayed from Help → Show the Clips tour. */
export const CLIPS_TOUR: TourStep[] = [
  { target: ".clips-panel", title: "Your clips", body: "Each clip is its own vertical edit: its length, cuts and Motion never change your full set. ‹ All clips or Esc goes back to the list." },
  { target: ".clip-handles", title: "Length on the beat", body: "Drag Start or End, or press [ and ]: they move a beat (⇧ a bar). A Reel is 15 to 60 s." },
  { target: ".framing-section", title: "Framing", body: "The lit window is exactly what Premiere gets. Drag the picture or use ◀ ▶ to frame a camera: it frames that camera in every clip." },
  { target: ".clip-export .export-go", title: "Export", body: "Export this clip saves one Premiere file with a 1080×1920 sequence. Export all clips puts every clip that can go in one file." },
];

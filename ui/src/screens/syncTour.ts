import type { TourStep } from "../ui/Tour";

/** The Sync tour: shown once on a first visit, replayed from Help → Show the Sync tour. Task 4 keeps these classes. */
export const SYNC_TOUR: TourStep[] = [
  { target: ".sync-list", title: "The list", body: "What needs you is marked." },
  { target: ".sync-listen", title: "Listen", body: "Play: music in your left ear, camera in your right." },
  { target: ".sync-nudge", title: "Drag to nudge", body: "Drag the camera's line, or ⌥← ⌥→, until it sounds like one." },
];

import type { TourStep } from "../ui/Tour";

/** The Sync tour: shown once on a first visit, replayed from Help → Show the Sync tour. Task 4 keeps these classes. */
export const SYNC_TOUR: TourStep[] = [
  { target: ".sync-list", title: "The list", body: "Everything that needs you is at the top." },
  { target: ".sync-listen", title: "Listen", body: "Play: the master is in your left ear, this camera in your right." },
  { target: ".sync-nudge", title: "Nudge", body: "Drag the camera's line, or press ⌥← ⌥→, until it sounds like one track." },
  { target: ".sync-accept", title: "Accept", body: "When it sounds right, accept. You can undo it." },
];

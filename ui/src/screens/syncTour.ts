import type { TourStep } from "../ui/Tour";

/** The Sync tour: shown once on a first visit, replayed from Help → Show the Sync tour. */
export const SYNC_TOUR: TourStep[] = [
  { target: ".sync-list", title: "Already done", body: "BoothSync lined up your cameras. A green dot means in time." },
  { target: ".sync-listen", title: "Play to check", body: "Watch the hands match the music." },
  { target: ".sync-off", title: "Looks off?", body: "Press this only if a picture is early or late." },
];

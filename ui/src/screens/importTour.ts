import type { TourStep } from "../ui/Tour";

/** The Import tour: shown once on a first visit, replayed from Help → Show the Import tour. */
export const IMPORT_TOUR: TourStep[] = [
  { target: ".import-master", title: "Master audio", body: "Start here: the full-set recording from your mixer or XDJ. Every camera lines up to it." },
  {
    target: ".cam-card, .import-empty",
    title: "One card per camera",
    body: "Add each GoPro's files or folder to its own card. MultiCut builds a proxy for each recording, then syncs it.",
  },
  { target: ".next-step", title: "What to do next", body: "This line always says the next step, with its button on the right." },
  { target: ".jobs-btn", title: "Jobs", body: "Everything MultiCut is working on, with time left. Press ⇧J to open it." },
];

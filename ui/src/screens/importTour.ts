import type { TourStep } from "../ui/Tour";

/** The Import tour: shown once on a first visit, replayed from Help → Show the Import tour. */
export const IMPORT_TOUR: TourStep[] = [
  { target: ".import-master", title: "Master audio", body: "Start here: the full-set recording. Every camera lines up to it." },
  { target: ".cam-card, .import-empty", title: "One row per camera", body: "Add each camera's files or folder to its own row." },
  { target: ".page-header", title: "What to do next", body: "This line says the next step. Its button is on the right; jobs are at the top right (⇧J)." },
];

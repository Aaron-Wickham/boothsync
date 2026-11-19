/** The Cuts, Motion, Export and Clips tours: each opens once on a first visit to its step and sits in the Help menu. */
import { useHelpTour } from "../lib/help";
import { CLIPS_TOUR } from "../screens/clipsTour";
import { Tour, useTour, type TourStep } from "../ui/Tour";

export type TourStepName = "cuts" | "motion" | "export" | "clips";

export const STEP_TOURS: Record<TourStepName, { name: string; steps: TourStep[] }> = {
  cuts: {
    name: "Cuts",
    steps: [
      { target: '.tl-heads [data-row="cuts"], .tl-tracks [data-row="cuts"]', title: "The Cuts row", body: "Each block is a cut, on the beat." },
      { target: ".kind-tiles", title: "Section tiles", body: "Set every drop, build or intro at once." },
      { target: ".cuts-ladder", title: "A cut", body: "Click a cut to change its length or camera. That locks it." },
    ],
  },
  motion: {
    name: "Motion",
    steps: [
      { target: '.tl-heads [data-row="motion"], .tl-tracks [data-row="motion"]', title: "The Motion row", body: "Each cut zooms in or out: the taller the shape, the bigger the zoom." },
      { target: '[data-testid="fx-motion"]', title: "Off / Low / Medium / High", body: "Pick how strong, for whatever is selected." },
    ],
  },
  export: {
    name: "Export",
    steps: [
      { target: ".export-tour-mark", title: "Start and end", body: "Drag the handles, or pick a length." },
      { target: ".export-room", title: "Room sound", body: "The camera mic before and after the music. Hear it plays it." },
      { target: ".export-go", title: "Export to Premiere", body: "One Premiere file with your cuts, Motion and fades." },
    ],
  },
  clips: { name: "Clips", steps: CLIPS_TOUR },
};

/**
 * Mount keyed by the step: `ready` holds while the tour's targets are on screen (Clips: once a clip is open).
 * The Clips tour is only in Help while a clip is open: on the clip list its marks (handles, framing, export) aren't there.
 */
export function StepTour({ step, ready }: { step: TourStepName; ready: boolean }) {
  const t = STEP_TOURS[step];
  const tour = useTour(step, ready);
  useHelpTour(`Show the ${t.name} tour`, tour.start, step !== "clips" || ready);
  return <Tour id={step} steps={t.steps} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />;
}

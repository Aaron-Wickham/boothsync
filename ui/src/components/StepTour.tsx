/** The Cuts, Motion, Colour, Clips and Export tours: each opens once on a first visit to its step and sits in the Help menu. */
import { useHelpTour } from "../lib/help";
import { CLIPS_TOUR } from "../screens/clipsTour";
import { Tour, useTour, type TourStep } from "../ui/Tour";

export type TourStepName = "cuts" | "motion" | "colour" | "export" | "clips";

export const STEP_TOURS: Record<TourStepName, { name: string; steps: TourStep[] }> = {
  cuts: {
    name: "Cuts",
    steps: [
      { target: '.tl-heads [data-row="cuts"], .tl-tracks [data-row="cuts"]', title: "The Cuts row", body: "Each block is a cut, on the beat." },
      { target: ".looks", title: "Looks", body: "Pick how the cut feels. The lines below have the detail." },
      { target: ".cuts-ladder", title: "A cut", body: "Click a cut to change its length or camera. That locks it." },
    ],
  },
  motion: {
    name: "Motion",
    steps: [
      { target: '.tl-heads [data-row="motion"], .tl-tracks [data-row="motion"]', title: "The Motion row", body: "Each cut zooms in or out: the taller the shape, the bigger the zoom." },
      { target: '[data-testid="fx-motion"]', title: "Pick a style", body: "It moves whatever is selected: the whole set, a section or one cut." },
    ],
  },
  colour: {
    name: "Color",
    steps: [
      { target: ".colour-level", title: "What to grade", body: "The whole set, or one camera on top of it." },
      { target: ".stage-cams", title: "Every camera", body: "The same moment on each one. Click one to grade it." },
      { target: ".scopes", title: "Scopes", body: "Brightness and color, read from the picture as you change it." },
    ],
  },
  export: {
    name: "Export",
    steps: [
      { target: ".export-picks .save-tile", title: "What to save", body: "Tick the full video, clips, or both." },
      { target: ".export-picks + .edit-panel .ui-rows", title: "Every setting", body: "Each line says what it is set to. Click one to change it." },
      { target: ".export-go", title: "Save", body: "Everything you ticked, one after the other." },
    ],
  },
  clips: { name: "Clips", steps: CLIPS_TOUR },
};

/**
 * Mount keyed by the step: `ready` holds while the tour's targets are on screen (Clips: once a clip is open).
 * The Clips tour is only in Help while a clip is open: on the Clips page its marks (handles, framing, export) aren't there.
 */
export function StepTour({ step, ready }: { step: TourStepName; ready: boolean }) {
  const t = STEP_TOURS[step];
  const tour = useTour(step, ready);
  useHelpTour(`Show the ${t.name} tour`, tour.start, step !== "clips" || ready);
  return <Tour id={step} steps={t.steps} open={tour.open} onClose={tour.close} focusOnOpen={tour.focusOnOpen} />;
}

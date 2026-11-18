/** The Cuts, Motion, Export and Clips tours: each opens once on a first visit to its step and sits in the Help menu. */
import { useHelpTour } from "../lib/help";
import { CLIPS_TOUR } from "../screens/clipsTour";
import { Tour, useTour, type TourStep } from "../ui/Tour";

export type TourStepName = "cuts" | "motion" | "export" | "clips";

export const STEP_TOURS: Record<TourStepName, { name: string; steps: TourStep[] }> = {
  cuts: {
    name: "Cuts",
    steps: [
      { target: '.tl-heads [data-row="cuts"], .tl-tracks [data-row="cuts"]', title: "The Cuts row", body: "Each block is a cut, on the beat. Click one to edit it." },
      { target: ".cuts-head", title: "Where you are", body: "Whole set › song › section type › section › range › cut. Click any of these to go back up. The most specific setting wins." },
      { target: ".cuts-ladder", title: "Section types", body: "On the whole set, set one thing for every drop, build or section of one type. Each setting says where it comes from." },
      { target: ".cuts-ladder", title: "A cut's length", body: "Select a cut, then use \u2212 1 beat or + 1 beat, or drag its edges. Changing a cut by hand locks it." },
      { target: '[data-tour="reroll"]', title: "Re-roll", body: "Don't like the cuts? Re-roll makes new ones. Locked cuts stay." },
    ],
  },
  motion: {
    name: "Motion",
    steps: [
      { target: '.tl-heads [data-row="motion"], .tl-tracks [data-row="motion"]', title: "The Motion row", body: "Each cut zooms in or out. The taller the shape, the bigger the zoom. Click a cut to change its Motion." },
      { target: ".motion-ladder .cuts-head", title: "Where you are", body: "Whole set › song › section type › section › range › cut. Click any of these to go back up. The most specific setting wins." },
      { target: '[data-testid="fx-motion"]', title: "Motion on or off, and how strong", body: "Switch Motion off, or slide it gentler or stronger, for whatever you're editing. The cuts stay as they are." },
      { target: ".motion-ladder", title: "A cut's own Motion", body: "Select a cut to give it its own Motion. That locks the cut, so a re-roll keeps it." },
    ],
  },
  export: {
    name: "Export",
    steps: [
      { target: ".export-tour-mark", title: "Where the video starts and ends", body: "The video starts a little before the music and ends a little after it. Drag the Start and End handles, or use \u2212 and + in the panel." },
      { target: ".export-room", title: "Room sound", body: "The camera mic you hear before the music starts and after it ends. Pick the one that sounds best; Hear it plays it." },
      { target: ".export-go", title: "Export to Premiere", body: "Saves one file for Premiere with your cuts, Motion and fades. Your original files stay where they are." },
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

import type { TimelineStep } from "./timelineStep";

/** The rows of the shared timeline, top to bottom (parent spec §5.3). */
export type TimelineRow = "sections" | "music" | "cuts" | "motion" | "cameras";
/** tall: the step's own row; short: a reference row; line: the camera lanes collapsed to one summary line. */
export type RowSize = "tall" | "short" | "line";
export interface RowLook {
  /** dimmed rows keep their content, focus and clicks; only their contrast drops */
  lit: boolean;
  size: RowSize;
}
export type StepRows = Record<TimelineRow, RowLook>;

const look = (lit: boolean, size: RowSize): RowLook => ({ lit, size });

const ROWS: Record<TimelineStep, StepRows> = {
  drops: { sections: look(true, "tall"), music: look(true, "tall"), cuts: look(false, "short"), motion: look(false, "short"), cameras: look(false, "line") },
  cuts: { sections: look(true, "tall"), music: look(true, "short"), cuts: look(true, "tall"), motion: look(false, "short"), cameras: look(true, "tall") },
  motion: { sections: look(true, "tall"), music: look(true, "short"), cuts: look(false, "short"), motion: look(true, "tall"), cameras: look(false, "line") },
  export: { sections: look(false, "short"), music: look(true, "tall"), cuts: look(false, "short"), motion: look(false, "short"), cameras: look(false, "line") },
  clips: { sections: look(true, "tall"), music: look(true, "short"), cuts: look(false, "short"), motion: look(false, "short"), cameras: look(false, "line") },
};

/** One clip open (spec §5.2): its own cuts tall, its Motion and the music short, the songs dimmed, the cameras one line. */
const CLIP_OPEN: StepRows = { sections: look(false, "short"), music: look(true, "short"), cuts: look(true, "tall"), motion: look(true, "short"), cameras: look(false, "line") };

/** Which rows a step lights and how tall each one is (Clips with a clip open: that clip's). Every row is always there: a step never hides one. */
export function stepRows(step: TimelineStep, clipOpen = false): StepRows {
  return step === "clips" && clipOpen ? CLIP_OPEN : ROWS[step];
}

/** The data attributes a row's head and track carry (app.css sizes and dims by them). */
export const rowAttrs = (row: TimelineRow, l: RowLook | undefined) =>
  l ? { "data-row": row, "data-lit": String(l.lit), "data-size": l.size } : { "data-row": row };

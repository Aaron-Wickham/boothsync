import type { TimelineStep } from "./timelineStep";

/** The rows of the shared timeline, top to bottom. */
export type TimelineRow = "sections" | "music" | "cuts" | "motion" | "cameras";
/**
 * Which rows a step lights. A dimmed row keeps its place, its height, its content, focus and clicks; only its
 * contrast drops. No step resizes, moves or hides a row: the timeline is one frame.
 */
export type StepRows = Record<TimelineRow, boolean>;

const lit = (...rows: TimelineRow[]): StepRows => ({
  sections: rows.includes("sections"),
  music: rows.includes("music"),
  cuts: rows.includes("cuts"),
  motion: rows.includes("motion"),
  cameras: rows.includes("cameras"),
});

const ROWS: Record<TimelineStep, StepRows> = {
  drops: lit("sections", "music"),
  cuts: lit("sections", "music", "cuts", "cameras"),
  motion: lit("sections", "music", "motion"),
  export: lit("music"),
  clips: lit("sections", "music"),
};
/** One clip open: its own cuts and Motion, against the music. */
const CLIP_OPEN = lit("music", "cuts", "motion");

export function stepRows(step: TimelineStep, clipOpen = false): StepRows {
  return step === "clips" && clipOpen ? CLIP_OPEN : ROWS[step];
}

/** The data attributes a row's head and track carry (app.css dims by them). */
export const rowAttrs = (row: TimelineRow, rows: StepRows | undefined) => (rows ? { "data-row": row, "data-lit": String(rows[row]) } : { "data-row": row });

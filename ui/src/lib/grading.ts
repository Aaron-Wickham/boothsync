/** A grade in the app: what a new one is, what the tools hold, and one not saved yet drawn on the picture while a control is moved. */
import { colourApi } from "../api/client";
import type { ColourName, ColourSettings, Grade, GradeDetail, GradeDraft, GradeLight, GradeTool, OneColour, Project, WheelName } from "../api/types";
import { clearDrafts, moveDrawn, parseCube, setDraft } from "./liveColour";
import { NEW_LIGHT, type Place } from "./areas";
import { readStored, writeNow } from "./storage";

export { NEW_LIGHT };
export const NEW_DETAIL: GradeDetail = { sharpen: 0, noise: 0, grain: 0, fade: 0, vignette: 0 };
export const NEW_GRADE: Grade = { ...NEW_LIGHT, wheels: {}, curves: {}, hues: {}, colours: {}, areas: [], detail: NEW_DETAIL, off: [] };
export const NEW_WHEEL = { x: 0, y: 0, level: 0 };

/** The colours worth a swatch, and where each is round the wheel (degrees in Oklab, as boothsync.grade_tools.hue_at reads the swatch). */
export const HUES: Record<Exclude<ColourName, "picked">, number> = { red: 27.7, skin: 53.9, yellow: 102.3, green: 151.2, blue: 267.8, purple: 313.9 };
export const oneColour = (hue: number, range = 40): OneColour => ({ hue, shade: 0, saturation: 0, brightness: 0, range });

const sorted = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v;
export const sameGrade = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const keysOf = (tool: GradeTool): (keyof Grade)[] => (tool === "light" ? (Object.keys(NEW_LIGHT) as (keyof GradeLight)[]) : tool === "curves" ? ["curves", "hues"] : [tool]);
/** The tool does something here. */
export const used = (g: Grade, tool: GradeTool) => keysOf(tool).some((k) => !sameGrade(g[k], NEW_GRADE[k]));
export const plainGrade = (g: Grade) => sameGrade(g, NEW_GRADE);
/** The tool as new, and on. */
export const resetTool = (g: Grade, tool: GradeTool): Grade => ({ ...g, ...Object.fromEntries(keysOf(tool).map((k) => [k, NEW_GRADE[k]])), off: g.off.filter((t) => t !== tool) });
export const switchTool = (g: Grade, tool: GradeTool, on: boolean): Grade => ({ ...g, off: on ? g.off.filter((t) => t !== tool) : [...g.off.filter((t) => t !== tool), tool] });

export function withWheel(g: Grade, name: WheelName, v: { x: number; y: number; level: number }): Grade {
  const { [name]: _was, ...rest } = g.wheels;
  return { ...g, wheels: v.x || v.y || v.level ? { ...rest, [name]: v } : rest };
}
export function withColour(g: Grade, name: ColourName, v: OneColour): Grade {
  const { [name]: _was, ...rest } = g.colours;
  return { ...g, colours: v.shade || v.saturation || v.brightness ? { ...rest, [name]: v } : rest };
}

/** Export's one line about the colour. A camera that has to be asked about comes first. */
export function colourSummary(v: ColourSettings | null, matched: boolean, project: Pick<Project, "cameras">): string {
  const ask = v?.cameras.find((c) => c.ask || c.found);
  if (ask) return `Check how ${project.cameras.find((c) => c.id === ask.camera_id)?.label ?? "a camera"} was filmed`;
  const g = v?.grade;
  const finer = [...(g?.sections ?? []), ...(g?.cuts ?? [])];
  const graded = !!g && [g.all, ...Object.values(g.cameras), ...finer.map((x) => x.grade)].some((x) => !plainGrade(x));
  const look = v && (v.look.name === "file" ? v.files?.find((f) => f.id === v.look.file)?.name : v.look.name === "natural" ? null : v.looks.find((l) => l.name === v.look.name)?.label);
  const own = Object.keys(g?.looks ?? {}).length > 0 ? "a look on a camera" : finer.some((x) => x.look) && "a look on a part of it";
  const parts = [matched && "cameras matched", graded && "graded", look ? `${look} look` : own].filter((x): x is string => !!x);
  if (!parts.length) return "As it was filmed";
  const say = parts.join(", ");
  return say[0].toUpperCase() + say.slice(1);
}

// ---- copy and paste, between cameras and projects ----

const COPIED = "boothsync:grade";
export const copyGrade = (g: Grade) => writeNow(COPIED, g);
export function copiedGrade(): Grade | null {
  const v = readStored(COPIED);
  return v && typeof v === "object" && !Array.isArray(v) ? { ...NEW_GRADE, ...(v as Partial<Grade>) } : null;
}

// ---- what is on screen ----

export interface Shown {
  rec: string;
  of: "preview" | "original";
  canvas: HTMLCanvasElement;
}
const DRAWN = "canvas.colour-canvas[data-draft]:not([hidden])";
const read = (canvas: HTMLCanvasElement | null): Shown | null => {
  const m = /^(.*):(preview|original)$/.exec(canvas?.dataset.draft ?? "");
  return canvas && m ? { rec: m[1], of: m[2] as Shown["of"], canvas } : null;
};
/** The large picture on the Colour step; null over a slate. */
export const shownNow = () => read(document.querySelector<HTMLCanvasElement>(`.video-grid.program .tile.on-air ${DRAWN}`));
/** A camera's picture, seen or not. */
export const pictureOf = (cameraId: string) => read(document.querySelector<HTMLCanvasElement>(`.video-grid.program [data-testid="tile-${CSS.escape(cameraId)}"] ${DRAWN}`));

/** Draws a grade that isn't saved: one request at a time, always the newest, so a drag never queues up. */
export class Drafts {
  private next: GradeDraft | null = null;
  private busy = false;
  private run = 0;
  private within: [number, number] | null = null;
  constructor(private readonly projectId: string) {}

  /** `within`: the only stretch of the music it is right for. */
  ask(d: Omit<GradeDraft, "rec_id" | "of">, within: [number, number] | null = null): void {
    const on = shownNow();
    if (!on) return;
    this.next = { rec_id: on.rec, of: on.of, ...d };
    this.within = within;
    if (!this.busy) void this.send();
  }

  /** An area of the picture on screen goes somewhere else, with the tables there are. False when it isn't drawn there. */
  move(from: Place, to: Place, within: [number, number] | null = null): boolean {
    const on = shownNow();
    if (!on || !moveDrawn(on.canvas, on.rec, on.of, from, to, within)) return false;
    this.next = null;
    this.run++; // one on its way has it where it was
    return true;
  }

  /** The pictures have their own colour again. */
  clear(): void {
    this.next = null;
    this.run++;
    clearDrafts();
  }

  private async send(): Promise<void> {
    this.busy = true;
    while (this.next) {
      const d = this.next;
      const { run, within } = this;
      this.next = null;
      try {
        const cube = parseCube(await colourApi.draft(this.projectId, d));
        if (run === this.run) setDraft(d.rec_id, d.of, cube, within);
      } catch {
        // the picture stays as it was; saving says what is wrong
      }
    }
    this.busy = false;
  }
}

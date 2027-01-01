/** Pictures of the made-up set read back as numbers, and how far apart two of them are. */
import type { Page } from "@playwright/test";
import type { EditView, Project } from "../src/api/types";
import { expect, type MadeSet, type Rgb, type Studio } from "./studio";

// how far apart two colors may be, as engine/tests/test_preview_is_export.py allows for a normal file: CIE L*a*b*, on average and for the 99th percentile
export const MEAN = 2.1;
export const MOST = 6.5;

/** engine/src/boothsync/colour_match.py `to_lab` */
function lab(rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  const f = (x: number) => (x > 0.008856 ? Math.cbrt(x) : 7.787 * x + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export interface Apart {
  mean: number;
  /** the 99th percentile, between the two nearest as numpy does */
  most: number;
}
export function apart(a: Rgb[], b: Rgb[]): Apart {
  expect(a.length, "the same patches").toBe(b.length);
  const off = a.map((x, i) => Math.hypot(...lab(x).map((v, k) => v - lab(b[i])[k]))).sort((x, y) => x - y);
  const at = 0.99 * (off.length - 1);
  const under = Math.floor(at);
  return { mean: off.reduce((x, y) => x + y, 0) / off.length, most: off[under] + (off[Math.min(under + 1, off.length - 1)] - off[under]) * (at - under) };
}
export function expectAlike(a: Rgb[], b: Rgb[], what: string): void {
  const { mean, most } = apart(a, b);
  expect(mean, `${what}: on average`).toBeLessThan(MEAN);
  expect(most, `${what}: at most`).toBeLessThan(MOST);
}

export interface Seen {
  /** whose picture it is */
  camera: string;
  /** the canvas shows, and the video under it doesn't */
  drawn: boolean;
  /** the middle of every patch, 0 to 1, row by row */
  patches: Rgb[];
}

/** The page's own code to read a picture's patches: given to the page as text, so both readers below share it. */
const PATCHES = `(from, cols, rows) => {
  const c = new OffscreenCanvas(from.width, from.height).getContext("2d", { willReadFrequently: true });
  c.drawImage(from, 0, 0);
  const all = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
    const px = c.getImageData(Math.round(((k + 0.5) * from.width) / cols) - 4, Math.round(((r + 0.5) * from.height) / rows) - 4, 8, 8).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < px.length; i++) if (i % 4 < 3) sum[i % 4] += px[i];
    all.push(sum.map((x) => x / 64 / 255));
  }
  return all;
}`;

/** The large picture on the Color step, as it is on the screen; null while there is none. */
export function shown(page: Page, { cols, rows }: MadeSet["grid"]): Promise<Seen | null> {
  return page.evaluate(`(() => {
    const canvas = document.querySelector(".video-grid.program .tile.on-air canvas.colour-canvas[data-draft]:not([hidden])");
    if (!canvas) return null;
    const video = canvas.previousElementSibling;
    const drawn = getComputedStyle(canvas).visibility === "visible" && getComputedStyle(video).opacity === "0";
    return { camera: canvas.dataset.camera, drawn, patches: (${PATCHES})(canvas, ${cols}, ${rows}) };
  })()`);
}

/** The finished video's frame at `t` seconds of the set, drawn by the engine as the export draws it. */
export async function exported(page: Page, studio: Studio, id: string, t: number): Promise<Rgb[]> {
  const { effective } = await studio.exportView(id);
  const url = `/api/projects/${id}/export/video/frame?for=set&t=${(t - effective!.start).toFixed(3)}`;
  const { cols, rows } = studio.set.grid;
  return page.evaluate(`(async () => {
    const r = await fetch(${JSON.stringify(url)});
    if (!r.ok) throw new Error(r.status + " " + (await r.text()));
    return (${PATCHES})(await createImageBitmap(await r.blob()), ${cols}, ${rows});
  })()`);
}

export interface Moment {
  t: number;
  camera: string;
  /** the picture as it was filmed */
  filmed: Rgb[];
}

/** What the camera filmed at `t` of the set, from what the set was made with. */
export function filmedAt(set: MadeSet, project: Project, camera: string, t: number): Rgb[] {
  const label = project.cameras.find((x) => x.id === camera)!.label;
  const made = set.cameras.find((c) => c.label === label && t >= c.offset_s && t < c.offset_s + c.seconds)!; // one that stopped has two files
  const second = Math.floor(t - made.offset_s);
  const count = Array.from({ length: set.grid.cols }, (_, k): Rgb => {
    const v = set.grid.cell[(second >> k) & 1];
    return [v, v, v];
  });
  return [...made.patches, ...count];
}

/** Moments inside cuts of the set, one for each camera: away from the cut's ends, and from where the picture's count goes up. */
export async function moments(studio: Studio, id: string): Promise<Omit<Moment, "filmed">[]> {
  const project = await studio.project(id);
  const { edit } = await studio.ask<EditView>(`/projects/${id}/edit`);
  const found = new Map<string, Omit<Moment, "filmed">>();
  for (const s of edit!.shots) {
    if (!s.camera_id || !s.recording_id || s.effects.length || found.has(s.camera_id)) continue;
    const offset = studio.set.cameras.find((c) => c.label === project.cameras.find((x) => x.id === s.camera_id)!.label)!.offset_s;
    const t = Math.ceil(s.start + 0.3 - offset) + 0.5 + offset;
    if (t < s.end - 0.3) found.set(s.camera_id, { t, camera: s.camera_id });
  }
  return [...found.values()];
}

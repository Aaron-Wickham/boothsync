/**
 * Placing a watermark, in the export's own pixels. What is kept is its share of the picture (`WatermarkPlace`), so it
 * looks the same at every size; the engine works out the place in a shape that has none yet (export/watermark.py).
 */
import type { VideoView, Watermark, WatermarkImage } from "../api/types";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Frame {
  w: number;
  h: number;
}

const short = (f: Frame) => Math.min(f.w, f.h);
/** The room left at the edges by the nine spots, and what a drag snaps to. */
export const margin = (f: Frame) => Math.round(short(f) * 0.04);

/** At least a tenth of it stays in the picture (the engine's `_in_sight`). */
export function inSight(b: Box, f: Frame): Box {
  const along = (at: number, size: number, side: number) => {
    const keep = Math.min(size, Math.max(8, Math.floor(size / 10)));
    return Math.max(keep - size, Math.min(side - keep, at));
  };
  return { ...b, x: along(b.x, b.w, f.w), y: along(b.y, b.h, f.h) };
}

/** `mark` with its place on this shape of frame set to `b`: the shape set last is the last one kept. */
export function withBox(mark: Watermark, b: Box, f: Frame, shape: string): Watermark {
  const { [shape]: _was, ...others } = mark.places;
  const at = inSight(b, f);
  return { ...mark, places: { ...others, [shape]: { x: (at.x + at.w / 2) / f.w, y: (at.y + at.h / 2) / f.h, size: at.w / short(f) } } };
}

/** Where it is on this frame, in whole pixels. A shape without a place of its own is the engine's to say. */
export function boxOf(mark: Watermark, view: VideoView): Box | null {
  const p = mark.places[view.shape];
  const f = view.made;
  if (!p) return view.watermark;
  const w = Math.max(1, Math.round(p.size * short(f)));
  const h = Math.max(1, Math.round((w * mark.height) / mark.width));
  return inSight({ x: Math.round(p.x * f.w - w / 2), y: Math.round(p.y * f.h - h / 2), w, h }, f);
}

export const percentOf = (b: Box, mark: Watermark) => Math.round((1000 * b.w) / mark.width) / 10;

/** The percents it can be on this frame: what the engine's `WatermarkPlace.size` takes (0.001 to 8 of the short side). */
export function sizeRange(mark: Pick<Watermark, "width">, f: Frame): { min: number; max: number } {
  const percent = (w: number) => (1000 * w) / mark.width;
  return { min: Math.ceil(percent(Math.max(1, Math.ceil(short(f) * 0.001)))) / 10, max: Math.floor(percent(short(f) * 8)) / 10 };
}

/** Sized to `w` wide around its center, in proportion. */
export function sized(b: Box, w: number, mark: Watermark): Box {
  const h = Math.max(1, Math.round((w * mark.height) / mark.width));
  return { x: Math.round(b.x + (b.w - w) / 2), y: Math.round(b.y + (b.h - h) / 2), w, h };
}

/** As big as the frame takes, in the middle; an image of the frame's own shape covers it whole. */
export function filled(mark: Pick<Watermark, "width" | "height">, f: Frame): Box {
  const own = mark.width / mark.height;
  const same = Math.abs(own / (f.w / f.h) - 1) < 0.01;
  const w = same ? Math.max(f.w, Math.ceil(f.h * own)) : Math.min(f.w, Math.round(f.h * own));
  const h = Math.round(w / own);
  return { x: Math.round((f.w - w) / 2), y: Math.round((f.h - h) / 2), w, h };
}

export const SPOTS = [
  { id: "top-left", name: "Top left", x: 0, y: 0 },
  { id: "top", name: "Top", x: 0.5, y: 0 },
  { id: "top-right", name: "Top right", x: 1, y: 0 },
  { id: "left", name: "Left", x: 0, y: 0.5 },
  { id: "center", name: "Center", x: 0.5, y: 0.5 },
  { id: "right", name: "Right", x: 1, y: 0.5 },
  { id: "bottom-left", name: "Bottom left", x: 0, y: 1 },
  { id: "bottom", name: "Bottom", x: 0.5, y: 1 },
  { id: "bottom-right", name: "Bottom right", x: 1, y: 1 },
] as const;
export type Spot = (typeof SPOTS)[number]["id"];

export function atSpot(b: Box, f: Frame, spot: Spot): Box {
  const s = SPOTS.find((x) => x.id === spot)!;
  const along = (share: number, size: number, side: number) => (share === 0.5 ? Math.round((side - size) / 2) : share === 0 ? margin(f) : side - size - margin(f));
  return { ...b, x: along(s.x, b.w, f.w), y: along(s.y, b.h, f.h) };
}

export const spotOf = (b: Box, f: Frame): Spot | null => SPOTS.find((s) => (({ x, y }) => Math.abs(x - b.x) <= 1 && Math.abs(y - b.y) <= 1)(atSpot(b, f, s.id)))?.id ?? null;

/** A new image: one made as a full overlay fills the frame; a logo goes bottom right, never enlarged. On an upright
 *  video it is placed as on a wide one, and the engine says where that is upright (export/watermark.py): top right. */
export function added(image: WatermarkImage, view: VideoView): Watermark {
  const upright = view.made.w < view.made.h && image.width >= image.height;
  const f = upright ? { w: 1920, h: 1080 } : view.made;
  const mark: Watermark = { image: image.id, name: image.name, width: image.width, height: image.height, on: true, opacity: 100, places: {} };
  const whole = Math.abs(image.width / image.height / (f.w / f.h) - 1) < 0.01 && image.width >= 1280;
  const w = Math.max(1, Math.round(Math.min(image.width, f.w * 0.3, (f.h * 0.2 * image.width) / image.height)));
  return withBox(mark, whole ? filled(mark, f) : atSpot(sized({ x: 0, y: 0, w: 0, h: 0 }, w, mark), f, "bottom-right"), f, upright ? "1.78" : view.shape);
}

/** Another image in the place of `mark`: as wide, around the same middle, in every shape. */
export const replaced = (mark: Watermark, image: WatermarkImage): Watermark => ({ ...mark, image: image.id, name: image.name, width: image.width, height: image.height, on: true });

/** `b` pulled onto the center lines, the margins and the frame's edges within `near` px, and the lines it is on. */
export function snapped(b: Box, f: Frame, near: number): { box: Box; lines: { x: number[]; y: number[] } } {
  const m = margin(f);
  const along = (at: number, size: number, side: number) => {
    const all = [
      { at: (side - size) / 2, line: side / 2 },
      { at: m, line: m },
      { at: side - m - size, line: side - m },
      { at: 0, line: 0 },
      { at: side - size, line: side },
    ].map((s) => ({ ...s, off: Math.abs(s.at - at) }));
    const best = all.reduce((x, y) => (y.off < x.off ? y : x));
    return best.off <= near ? { at: Math.round(best.at), lines: [best.line] } : { at: Math.round(at), lines: [] };
  };
  const x = along(b.x, b.w, f.w);
  const y = along(b.y, b.h, f.h);
  return { box: { ...b, x: x.at, y: y.at }, lines: { x: x.lines, y: y.lines } };
}

export type Corner = "nw" | "ne" | "sw" | "se";

/** Corner `c` dragged by (dx, dy): the one across stays where it is, and the shape is kept. */
export function dragged(b: Box, c: Corner, dx: number, dy: number, mark: Watermark, f: Frame): Box {
  const right = c.endsWith("e") ? 1 : -1;
  const down = c.startsWith("s") ? 1 : -1;
  // along the diagonal: whichever way the pointer went further counts most
  const grow = (dx * right * b.w + dy * down * b.h) / Math.hypot(b.w, b.h);
  const w = Math.round(Math.min(Math.max(b.w + (grow * b.w) / Math.hypot(b.w, b.h), Math.max(8, short(f) * 0.005)), short(f) * 8));
  const h = Math.max(1, Math.round((w * mark.height) / mark.width));
  return { x: right > 0 ? b.x : b.x + b.w - w, y: down > 0 ? b.y : b.y + b.h - h, w, h };
}

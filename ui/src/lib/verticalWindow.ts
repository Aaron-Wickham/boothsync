/**
 * The vertical monitor's geometry (spec §5.2–5.3): where the lit window (1080 wide, or another shape's `frame`) sits on the 16:9
 * program tile, and how the picture moves under it, from the same maths as the export (lib/framing.ts,
 * export/clip.py).
 *
 * All positions are fractions of the tile's width. The picture is drawn `object-fit: contain` in the
 * 16:9 tile; the window is drawn at its zoom-1 place (the window at `clampX(x, 1)`, 1080 sequence px
 * wide). Motion zooms the picture around the window's centre: in Premiere the picture is scaled by
 * fit × zoom and moved by `offsetPx(x, …, zoom)`, so the window shows the picture around `clampX(x, zoom)`.
 * Here the picture is scaled by zoom with its transform-origin at the window's centre and moved by
 * `offset`, which puts that same point of the picture at the window's centre.
 */
import type { DjSeen, Framing, PeopleBox, PeopleSamples, Shot, SyncResult } from "../api/types";
import { CLIP_FRAME, clampX, djAt, fit, followPath, type FrameSize, type PathPoint } from "./framing";
import { toMaster, toRecording } from "./syncMap";

export const TILE_ASPECT = 16 / 9;
/** The documented default: a camera nobody has framed yet. */
export const DEFAULT_FRAMING: Framing = Object.freeze({ mode: "fixed", x: 0.5 }) as Framing;
/** ◀ ▶ move the window this much of the picture's width */
export const FRAMING_STEP = 0.02;
/** where Reels and TikTok put their buttons and caption: the top and bottom of the 9:16 frame */
export const PHONE_TOP = 0.14;
export const PHONE_BOTTOM = 0.2;

export interface Span {
  left: number;
  width: number;
}

/** The picture's place in the tile (`object-fit: contain`): full width unless it is narrower than 16:9. */
export function pictureSpan(srcW: number, srcH: number, tileAspect = TILE_ASPECT): Span {
  const width = Math.min(1, srcW / srcH / tileAspect);
  return { left: (1 - width) / 2, width };
}

export interface WindowGeometry {
  /** the window's left edge and width (fixed while zooming) */
  left: number;
  width: number;
  /** its centre: the picture's transform-origin */
  centre: number;
  /** the picture's translate (0 at zoom 1) */
  offset: number;
  /** the window's centre across the picture (0..1) at this zoom: what Premiere shows in the middle */
  x: number;
}

/** The window for framing x at Motion zoom `zoom` on a srcW × srcH picture. */
export function windowAt(x: number, zoom: number, srcW: number, srcH: number, tileAspect = TILE_ASPECT, frame = CLIP_FRAME): WindowGeometry {
  const pic = pictureSpan(srcW, srcH, tileAspect);
  const c1 = clampX(x, srcW, srcH, 1, frame);
  const cz = clampX(x, srcW, srcH, zoom, frame);
  const width = pic.width * Math.min(1, frame[0] / (srcW * fit(srcW, srcH, frame)));
  const centre = pic.left + c1 * pic.width;
  return { left: centre - width / 2, width, centre, offset: zoom * pic.width * (c1 - cz), x: cz };
}

/** Where a point `p` across the picture (0..1) is drawn in the tile once the picture is zoomed and moved. */
export function pictureToTile(p: number, g: WindowGeometry, zoom: number, pic: Span): number {
  return g.centre + g.offset + zoom * (pic.left + p * pic.width - g.centre);
}

/** The framing a cut is shown and exported with: its own, else its camera's, else the default. */
export function framingOf(shot: Pick<Shot, "framing" | "camera_id"> | null, cameras: Record<string, Framing>): Framing {
  if (shot?.framing) return shot.framing;
  return (shot?.camera_id && cameras[shot.camera_id]) || DEFAULT_FRAMING;
}

/** One ◀ or ▶ press: FRAMING_STEP across, kept where the window can go at zoom 1. */
export function stepX(x: number, dir: -1 | 1, srcW: number, srcH: number, frame = CLIP_FRAME): number {
  return roundX(clampX(clampX(x, srcW, srcH, 1, frame) + dir * FRAMING_STEP, srcW, srcH, 1, frame));
}

/** A dragged x, kept where the window can go at zoom 1 (the slider never holds a place it can't show). */
export function dragX(x: number, srcW: number, srcH: number, frame = CLIP_FRAME): number {
  return roundX(clampX(Math.min(1, Math.max(0, x)), srcW, srcH, 1, frame));
}

/** "9:16", as the shape is picked by; a wide one: the whole picture, with black around it. */
export const shapeWord = ([w, h]: FrameSize) => (w > h ? "The whole picture" : ([["9:16", 9 / 16], ["4:5", 4 / 5]] as const).find(([, r]) => Math.abs(w / h - r) < 0.01)?.[0] ?? "1:1");

const roundX = (x: number) => Math.round(x * 1e4) / 1e4;

// ---- Follow the DJ: the cut's path, as the export keys it ----

/** One straight stretch of a cut's Motion in sequence frames: [fa, fb), scale at fa, scale at fb - 1. */
export type MotionSeg = [number, number, number, number];

/**
 * The cut's Motion as the export reads it (export/common.py motion_of): one segment per Motion event over
 * frames [fa, fb), split at the frame of a drop inside the cut; null when it holds still.
 */
export function motionOf(shot: Pick<Shot, "effects">, fa: number, fb: number, frame: (t: number) => number): MotionSeg[] | null {
  const ev = shot.effects.filter((x) => x.kind === "motion").sort((x, y) => x.start - y.start);
  if (!ev.length || ev.every((e) => Math.abs((e.scale_from || 1) - (e.scale_to || 1)) <= 1e-9)) return null;
  const edges = [fa, ...ev.slice(1).map((e) => Math.min(Math.max(frame(e.start), fa), fb)), fb];
  const segs: MotionSeg[] = [];
  ev.forEach((e, j) => {
    if (edges[j + 1] > edges[j]) segs.push([edges[j], edges[j + 1], e.scale_from || 1, e.scale_to || 1]);
  });
  return segs.length ? segs : null;
}

/** The zoom at a frame (export/common.py zoom_at): straight along the segment holding it. */
export function zoomAtFrame(motion: MotionSeg[] | null, f: number): number {
  if (!motion) return 1;
  const [fa, fb, a, z] = motion.find((m) => f < m[1]) ?? motion[motion.length - 1];
  return a + ((z - a) * (f - fa)) / Math.max(1, fb - 1 - fa);
}

export interface CutPathArgs {
  shot: Pick<Shot, "start" | "end" | "effects">;
  clip: { start: number; end: number };
  fps: number;
  sync: SyncResult;
  people: PeopleSamples;
  startX: number;
  srcW: number;
  srcH: number;
  frame?: FrameSize;
}

/**
 * (recording time, x) points of the window following the DJ through one cut of a clip: export/clip.py
 * `_follow`, from the cut's first sequence frame to its last, with the Motion zoom ramped linearly
 * over the cut's frames.
 */
export function cutFollowPath({ shot, clip, fps, sync, people, startX, srcW, srcH, frame: size = CLIP_FRAME }: CutPathArgs): PathPoint[] {
  const frame = (t: number) => Math.round((t - clip.start) * fps);
  const time = (f: number) => clip.start + f / fps;
  const fa = frame(Math.max(shot.start, clip.start));
  const fb = frame(Math.min(shot.end, clip.end));
  const last = Math.max(fa, fb - 1);
  const motion = motionOf(shot, fa, fb, frame);
  const zoomAt = (f: number) => zoomAtFrame(motion, f);
  const zooms = (recT: number) => zoomAt(Math.min(Math.max((toMaster(sync, recT) - clip.start) * fps, fa), last));
  return followPath(people.track, people.rate, toRecording(sync, time(fa)), toRecording(sync, time(last)), startX, srcW, srcH, zooms, size);
}

/** The path's x at recording time t: straight between its points, held before the first and after the last. */
export function pathX(path: PathPoint[], t: number): number {
  if (t <= path[0][0]) return path[0][1];
  for (let i = 1; i < path.length; i++) {
    const [t0, x0] = path[i - 1];
    const [t1, x1] = path[i];
    if (t <= t1) return t1 - t0 <= 0 ? x1 : x0 + ((x1 - x0) * (t - t0)) / (t1 - t0);
  }
  return path[path.length - 1][1];
}

/** The DJ at recording time t, or null while they aren't seen (the window then holds, or drifts to where they come back). */
export const djSeen = (p: PeopleSamples, t: number): DjSeen | null => djAt(p.track, p.rate, t);

/** Everyone seen well enough at recording time t: who "This is the DJ" can pick (the engine's dj_track.SURE). */
export function peopleAt(p: PeopleSamples, t: number): PeopleBox[] {
  const i = Math.floor((t - p.lag) * p.rate + 0.5);
  return (p.samples[i] ?? []).filter((b) => b.conf >= 0.5);
}

/** The picture's height as a fraction of the tile's (1 unless it is wider than 16:9). */
export function pictureHeight(srcW: number, srcH: number, tileAspect = TILE_ASPECT): number {
  return Math.min(1, tileAspect / (srcW / srcH));
}

/** `p` down the picture (0..1), as drawn in the tile: Motion zooms around the middle of its height. */
export const downToTile = (p: number, zoom: number, picH: number) => 0.5 + zoom * picH * (p - 0.5);

/** The point of the picture (0..1 across and down) drawn at (left, top) of the tile; null outside the picture. */
export function tileToPicture(left: number, top: number, g: WindowGeometry, zoom: number, pic: Span, picH: number): { x: number; y: number } | null {
  const x = ((left - g.centre - g.offset) / zoom + g.centre - pic.left) / pic.width;
  const y = (top - 0.5) / (zoom * picH) + 0.5;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

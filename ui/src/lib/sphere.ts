/**
 * 360 cameras: where an angle looks, and how that shows on screen. The same view as the engine's (media/sphere.py):
 * change both together. Yaw turns right, pitch tilts up, roll leans the camera clockwise, in degrees; `fov` is how much
 * the longer side of the frame takes in.
 */
import type { Camera, Project, Recording, SphereView } from "../api/types";

const R = Math.PI / 180;

/** Width, as the panel offers it. */
export const WIDTHS = [
  { value: "close", label: "Close", fov: 45 },
  { value: "medium", label: "Medium", fov: 70 },
  { value: "wide", label: "Wide", fov: 95 },
  { value: "extra", label: "Extra wide", fov: 120 },
] as const;
export type Width = (typeof WIDTHS)[number]["value"];

export const AHEAD: SphereView = { yaw: 0, pitch: 0, roll: 0, fov: 95 };
/** as far up or down as a drag goes: past it the picture turns over */
const PITCH_MOST = 85;

/** The one of the four nearest a view's own. */
export const widthOf = (view: SphereView): Width => WIDTHS.reduce((a, b) => (Math.abs(b.fov - view.fov) < Math.abs(a.fov - view.fov) ? b : a)).value;
export const withWidth = (view: SphereView, width: Width): SphereView => ({ ...view, fov: WIDTHS.find((w) => w.value === width)!.fov });
/** One step closer (-1) or wider (1); the same view at either end. */
export function zoomed(view: SphereView, by: 1 | -1): SphereView {
  const i = WIDTHS.findIndex((w) => w.value === widthOf(view));
  return withWidth(view, WIDTHS[Math.max(0, Math.min(WIDTHS.length - 1, i + by))].value);
}

export const turned = (yaw: number): number => ((((yaw + 180) % 360) + 360) % 360) - 180;
const round = (n: number) => Math.round(n * 100) / 100;
const tidy = (v: SphereView): SphereView => ({ ...v, yaw: round(turned(v.yaw)), pitch: round(Math.max(-PITCH_MOST, Math.min(PITCH_MOST, v.pitch))) });

export const sameView = (a: SphereView, b: SphereView) => a.yaw === b.yaw && a.pitch === b.pitch && a.roll === b.roll && a.fov === b.fov;
/** What a still's address says of its picture: its color, and where the angle looks, so a new one of either is asked for. */
export function stillKey(rec: Recording | null | undefined, colour?: string | null): string | null {
  const view = rec && viewOf360(rec);
  return [colour, view && viewKey(view)].filter(Boolean).join("@") || null;
}
/** Names a view in an address, so its pictures are asked for again when it is aimed elsewhere. */
export const viewKey = (v: SphereView) => [v.yaw, v.pitch, v.roll, v.fov].map((n) => +n.toFixed(2)).join("_");

/** The tangents of half the frame, across and up. */
export function reach(view: SphereView, aspect: number): [number, number] {
  const half = Math.tan((view.fov * R) / 2);
  return aspect >= 1 ? [half, half / aspect] : [half * aspect, half];
}

/** Longitude and latitude in degrees at `x`, `y` (0 to 1) of the view. */
export function lookAt(view: SphereView, aspect: number, x: number, y: number): [number, number] {
  const [tx, ty] = reach(view, aspect);
  const [cr, sr, cp, sp] = [Math.cos(view.roll * R), Math.sin(view.roll * R), Math.cos(view.pitch * R), Math.sin(view.pitch * R)];
  const [u, v] = [(2 * x - 1) * tx, (1 - 2 * y) * ty];
  const [px, qy] = [u * cr + v * sr, v * cr - u * sr];
  const [py, pz] = [qy * cp + sp, cp - qy * sp];
  return [turned(Math.atan2(px, pz) / R + view.yaw), Math.asin(py / Math.hypot(px, py, pz)) / R];
}

/** Where that direction is in the view, 0 to 1 inside the frame: `lookAt` the other way. null for one behind it. */
export function placeOn(view: SphereView, aspect: number, lon: number, lat: number): [number, number] | null {
  const [tx, ty] = reach(view, aspect);
  const [cr, sr, cp, sp] = [Math.cos(view.roll * R), Math.sin(view.roll * R), Math.cos(view.pitch * R), Math.sin(view.pitch * R)];
  const [a, b] = [(lon - view.yaw) * R, lat * R];
  const [px, qy, qz] = [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)];
  const [py, pz] = [qy * cp - qz * sp, qz * cp + qy * sp];
  if (pz <= 1e-6) return null;
  return [((px * cr - py * sr) / pz / tx + 1) / 2, (1 - (py * cr + px * sr) / pz / ty) / 2];
}

/** The picture dragged by a part of its own width and height: what was under the pointer stays about under it. */
export function dragged(view: SphereView, aspect: number, dx: number, dy: number): SphereView {
  const [tx, ty] = reach(view, aspect);
  // looking far up or down, a turn moves the middle of the picture less
  const lean = Math.max(0.25, Math.cos(view.pitch * R));
  return tidy({ ...view, yaw: view.yaw - (2 * tx * dx) / R / lean, pitch: view.pitch + (2 * ty * dy) / R });
}
/** Turned and tilted by some degrees: the arrow keys, and an outline dragged on the strip. */
export const nudged = (view: SphereView, yaw: number, pitch: number): SphereView => tidy({ ...view, yaw: view.yaw + yaw, pitch: view.pitch + pitch });

/** How much of the sphere's height the strip shows, from its middle: the floor and the ceiling are mostly stretched. */
export const STRIP_PART = 1 / 1.8;

/** The frame's edge on the strip, as SVG path data in a box of 360 x 100. Drawn three times, a turn apart, so it goes on past the ends. */
export function outline(view: SphereView, aspect: number): string {
  const n = 16;
  const edge: [number, number][] = [];
  for (let side = 0; side < 4; side++)
    for (let i = 0; i < n; i++) {
      const t = i / n;
      edge.push(side === 0 ? [t, 0] : side === 1 ? [1, t] : side === 2 ? [1 - t, 1] : [0, 1 - t]);
    }
  let last = view.yaw;
  let turns = 0;
  const points = edge.map(([x, y]) => {
    const [lon, lat] = lookAt(view, aspect, x, y);
    // unrolled: neighbors on the edge are neighbors on the strip
    last += turned(lon - last);
    turns = Math.max(turns, Math.abs(last - view.yaw));
    return [last + 180, 50 - (lat / (180 * STRIP_PART)) * 100] as const;
  });
  // looking at a pole the edge goes all the way round: a line across, not a shape
  const round360 = Math.abs(points[points.length - 1][0] - points[0][0]) > 180;
  const at = (k: number) => points.map(([x, y]) => `${(x + 360 * k).toFixed(1)} ${y.toFixed(1)}`).join("L");
  return [-1, 0, 1].map((k) => `M${at(k)}${round360 ? "" : "Z"}`).join("");
}

// ---- which cameras are angles ----

export const is360 = (cam: Pick<Camera, "recordings">): boolean => !!cam.recordings[0]?.media?.[0]?.sphere;
/** Where a recording looks; null for a flat one. */
export const viewOf360 = (rec: Pick<Recording, "media" | "view"> | null | undefined): SphereView | null => (rec?.media?.[0]?.sphere ? (rec.view ?? AHEAD) : null);
export const cameraView = (cam: Pick<Camera, "recordings">): SphereView => viewOf360(cam.recordings[0]) ?? AHEAD;
/** The camera whose files an angle is cut from: itself for any other. */
export const leadId = (cam: Pick<Camera, "id" | "angle_of">): string => cam.angle_of ?? cam.id;
/** All angles of one 360 camera, its first one first. */
export const anglesOf = (cameras: Camera[], leadCam: string): Camera[] => cameras.filter((c) => leadId(c) === leadCam);
/** The cameras there were in the room: a 360 one once, whatever its angles. */
export const realCameras = <T extends Pick<Project, "cameras">>(project: T): Camera[] => (project.cameras.some((c) => c.angle_of) ? project.cameras.filter((c) => !c.angle_of) : project.cameras);
/** What the camera itself is called; an angle's own name is its label. */
export const cameraName = (cam: Pick<Camera, "label" | "source">): string => cam.source ?? cam.label;
/** Whether its files could be 360 or ordinary: twice as wide as high (engine: can_be_sphere). Never a 360 camera's own files. */
export const canBe360 = (cam: Pick<Camera, "recordings">): boolean => {
  const m = cam.recordings[0]?.media?.[0];
  return !!m && !m.lenses && (!!m.sphere || (m.height > 0 && Math.abs(m.width / m.height - 2) <= 0.01));
};
/** A 360 video has its pictures (not its video) before its preview is made: the engine cuts them out of the original. Not out
 * of a 360 camera's own file: that one is put together for the preview. */
export const seenFrom360 = (rec: Recording): boolean => !!rec.media?.[0]?.sphere && !rec.media[0].lenses && !rec.offline;
/** The most angles one camera can have (engine: angles.MOST). */
export const MOST_ANGLES = 8;

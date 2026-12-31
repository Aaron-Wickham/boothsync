/**
 * Where a 360 angle looks at every moment of a cut: its own way (still, or turning with the DJ), or the cut's: held still,
 * turning with the DJ, or going from one view to another. The same sums as the engine's (aim.py, sphere_follow.py):
 * change both together.
 */
import type { Aim, Camera, DjPick, Project, Recording, Shot, SphereView } from "../api/types";
import { runOf } from "./editSelection";
import type { LooksAt } from "./liveColour";
import { cameraView, is360, lookAt, reach, sameView, turned, viewKey } from "./sphere";
import { toRecording } from "./syncMap";

const R = Math.PI / 180;
const WIDE = 16 / 9;
const PITCH_MOST = 90;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

type Line = [t: number, deg: number][];
/** Which way the DJ is from the camera: corners of straight lines over the recording's time, and where they mostly are. */
export interface Path360 {
  yaw: Line;
  pitch: Line;
  middle: [yaw: number, pitch: number];
}
export type FollowStatus = "asking" | "finding" | "found" | "nobody" | "failed" | "no_preview";
export interface Followed {
  status: FollowStatus;
  path: Path360 | null;
  /** who the DJ is, where the user said so around there */
  picks?: DjPick[];
}
/** What was found of the DJ for a recording and a view that follows them. */
export type Paths = (recId: string, view: SphereView) => Followed;

function on(line: Line, t: number): number {
  let [a, b] = [0, line.length];
  while (a < b) {
    const m = (a + b) >> 1;
    if (line[m][0] <= t) a = m + 1;
    else b = m;
  }
  if (a === 0) return line[0][1];
  if (a === line.length) return line[a - 1][1];
  const [[t0, x], [t1, y]] = [line[a - 1], line[a]];
  return x + ((y - x) * (t - t0)) / (t1 - t0);
}
const off = (p: Path360, t: number): [number, number] => [on(p.yaw, t) - p.middle[0], on(p.pitch, t) - p.middle[1]];
/** How far to a side the DJ may be from the middle of the view, to be in the picture whatever its shape (degrees). */
const room = (view: SphereView) => Math.atan(Math.tan((view.fov * R) / 2) / WIDE) / R;
const round = (n: number) => Math.round(n * 100) / 100;
/** A view as it is saved. */
export const tidy = (v: SphereView): SphereView => ({ yaw: round(v.yaw), pitch: round(v.pitch), roll: round(v.roll), fov: round(v.fov) });
const moved = (v: SphereView, yaw: number, pitch: number): SphereView => ({ ...v, yaw: turned(yaw), pitch: clamp(pitch, -PITCH_MOST, PITCH_MOST) });

/** The view, or turned to the DJ where it wouldn't have them in the picture. */
export function anchored(p: Path360, view: SphereView): SphereView {
  const r = room(view) + 0.01;
  return Math.abs(turned(p.middle[0] - view.yaw)) <= r && Math.abs(p.middle[1] - view.pitch) <= r ? view : { ...view, yaw: turned(p.middle[0]), pitch: p.middle[1] };
}
/** The view that keeps the DJ where `view` mostly has them, at `t` of the recording. */
export function followed(p: Path360, view: SphereView, t: number): SphereView {
  const v = anchored(p, view);
  const [dy, dp] = off(p, t);
  return moved(v, v.yaw + dy, v.pitch + dp);
}
/** The view to follow with, for it to be `view` at `t`; the DJ stays in the picture. */
export function followBase(p: Path360, view: SphereView, t: number): SphereView {
  const [dy, dp] = off(p, t);
  const r = room(view);
  const to = moved(view, p.middle[0] + clamp(turned(view.yaw - dy - p.middle[0]), -r, r), p.middle[1] + clamp(view.pitch - dp - p.middle[1], -r, r));
  return tidy(to);
}
/** An aimed view changed by hand as it looks at `t`: with a path, what is on screen then is what changes. */
export const through = (p: Path360 | null, view: SphereView, t: number, to: (v: SphereView) => SphereView): SphereView => (p ? followBase(p, to(followed(p, view, t)), t) : to(view));

/** The view `u` (0 to 1) of the way through a move: off gently, and to a stop the same way. */
export function movedView(aim: Aim, u: number): SphereView {
  const [a, z, x] = [aim.view, aim.end ?? aim.view, clamp(u, 0, 1)];
  const k = x * x * (3 - 2 * x);
  return { yaw: turned(a.yaw + turned(z.yaw - a.yaw) * k), pitch: a.pitch + (z.pitch - a.pitch) * k, roll: a.roll + (z.roll - a.roll) * k, fov: a.fov + (z.fov - a.fov) * k };
}

export type MoveEnd = "start" | "end";
/** The view an aim is changed by: a move has two. */
export const viewIn = (aim: Aim, end: MoveEnd): SphereView => (aim.mode === "move" && end === "end" ? (aim.end ?? aim.view) : aim.view);
export const withView = (aim: Aim, end: MoveEnd, view: SphereView): Aim => (aim.mode === "move" ? { mode: "move", view: aim.view, end: aim.end ?? aim.view, [end === "end" ? "end" : "view"]: view } : { mode: aim.mode, view });

/** How an angle is aimed by itself. */
export const angleAim = (cam: Pick<Camera, "recordings" | "follow">): Aim => ({ mode: cam.follow ? "follow" : "hold", view: cameraView(cam) });
/** The view at `t` of the recording, for a cut from `t0` to `t1` of it. */
export function aimAt(aim: Aim, path: Path360 | null, t: number, t0: number, t1: number): SphereView {
  if (aim.mode === "follow" && path) return followed(path, aim.view, t);
  if (aim.mode === "move" && t1 > t0) return movedView(aim, (t - t0) / (t1 - t0));
  return aim.view;
}

/**
 * A view in a frame of another shape, as the 16:9 picture it is the middle of: the monitors draw 16:9 and show the middle.
 * `aspect` 16:9 is the view itself.
 */
export function wideOf(view: SphereView, aspect: number): SphereView {
  if (Math.abs(aspect - WIDE) < 0.01) return view;
  const [tx, ty] = reach(view, aspect);
  return { ...view, fov: (2 * Math.atan(Math.max(ty * WIDE, tx))) / R };
}

/** A point of the view as a place in the whole picture, 0 to 1 across and down: how a pick of the DJ is kept. */
export function placeIn(view: SphereView, aspect: number, x: number, y: number): { x: number; y: number } {
  const [lon, lat] = lookAt(view, aspect, x, y);
  return { x: (lon + 180) / 360, y: (90 - lat) / 180 };
}

export const sameAim = (a: Aim | null | undefined, b: Aim | null | undefined): boolean =>
  !a || !b ? !a && !b : a.mode === b.mode && sameView(a.view, b.view) && (a.mode !== "move" || sameView(a.end ?? a.view, b.end ?? b.view));

/** The whole cut a shot is part of. */
export function cutSpan(shots: Shot[], shot: Shot): { start: number; end: number } {
  const i = shots.indexOf(shot);
  if (i < 0) return { start: shot.start, end: shot.end };
  const [a, b] = runOf(shots, i);
  return { start: shots[a].start, end: shots[b].end };
}

export interface Follows {
  recId: string;
  view: SphereView;
}
export const followKey = (f: Follows) => `${f.recId}@${viewKey(f.view)}`;
/** Every view that turns with the DJ: the angles', and the cuts' own. */
export function followsIn(cameras: Camera[], shots: Shot[]): Follows[] {
  const out = new Map<string, Follows>();
  const add = (f: Follows) => out.set(followKey(f), f);
  const round = new Set<string>();
  for (const c of cameras) {
    if (!is360(c)) continue;
    for (const r of c.recordings) {
      round.add(r.id);
      if (c.follow) add({ recId: r.id, view: cameraView(c) });
    }
  }
  for (const s of shots) if (s.aim?.mode === "follow" && s.recording_id && round.has(s.recording_id)) add({ recId: s.recording_id, view: s.aim.view });
  return [...out.values()];
}

/** The lead recording a 360 angle's one is cut from: what is found in it is kept under that. */
export const leadRec = (rec: Pick<Recording, "id" | "angle_of">): string => rec.angle_of ?? rec.id;

/** A cut whose aim is being changed, not saved yet. `shows`: the view under the hand, all through it. */
export interface AimDraft {
  shot: Shot;
  /** every cut of its angle */
  all: boolean;
  /** null: as its angle does */
  aim: Aim | null;
  shows?: SphereView;
}
/** Whether what is being changed covers a cut. */
export function draftCovers(shots: Shot[], d: AimDraft, s: Shot): boolean {
  if (s.camera_id !== d.shot.camera_id || s.hold != null) return false;
  if (d.all) return true;
  const { start, end } = cutSpan(shots, shots.find((x) => Math.abs(x.start - d.shot.start) < 1e-6) ?? d.shot);
  return s.start >= start - 1e-6 && s.end <= end + 1e-6;
}

/** Where a recording of an angle looks, for a video of it. `shots`: the cuts on screen; none, the angle by itself. */
export function looksOf(
  { sync, shots, paths, aspect, clock, draft }: { sync: Project["sync"]; shots: Shot[]; paths: Paths; aspect: number; clock: (() => number) | null; draft?: AimDraft | null },
  cam: Camera,
  rec: Recording,
): SphereView | LooksAt | null {
  if (!is360(cam)) return null;
  const plain = angleAim(cam);
  const drafted = (s: Shot) => (draft && draftCovers(shots, draft, s) ? draft : null);
  const mine = shots.flatMap((s) => {
    if (s.recording_id !== rec.id) return [];
    const d = drafted(s);
    const aim = d ? d.aim : (s.aim ?? null);
    return aim || d?.shows ? [{ s, aim: aim ?? plain, shows: d?.shows, span: cutSpan(shots, s) }] : [];
  });
  const pathFor = (aim: Aim) => (aim.mode === "follow" ? paths(rec.id, aim.view).path : null);
  const base = pathFor(plain);
  if (!mine.length && !base) return wideOf(plain.view, aspect);
  const map = sync[rec.id];
  const at = (x: number) => (map ? toRecording(map, x) : 0);
  const cuts = mine.map((m) => ({ ...m, path: pathFor(m.aim), t0: at(m.span.start), t1: at(m.span.end) }));
  const now = () => {
    const t = clock?.();
    return t === undefined ? undefined : cuts.find((c) => c.s.start - 1e-6 <= t && t < c.s.end - 1e-6);
  };
  const look = (t: number) => {
    const c = now();
    return wideOf(c ? (c.shows ?? aimAt(c.aim, c.path, t, c.t0, c.t1)) : aimAt(plain, base, t, 0, 0), aspect);
  };
  return Object.assign(look, { cut: () => now()?.s ?? null });
}

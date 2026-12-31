/**
 * A clip playing on its card: which recording is on air, how far into its proxy, and where the 9:16 crop sits,
 * from the clip's own cuts and the same follow path the export uses (lib/verticalWindow). No Motion and no sound.
 */
import type { Framing, PeopleSamples, Project, Shot } from "../api/types";
import { shotAt } from "./edit";
import { toRecording } from "./syncMap";
import { cutFollowPath, framingOf, pathX, windowAt } from "./verticalWindow";
import { fileAt } from "./useVerticalMonitor";

export type Span = { start: number; end: number };
type Source = Pick<Project, "cameras" | "sync">;

/** The cuts inside the clip that have a picture to play (a preview file, a sync), in order. */
export function previewShots(project: Source, shots: Shot[], clip: Span): Shot[] {
  const playable = new Set(project.cameras.flatMap((c) => c.recordings.filter((r) => r.proxy_path && project.sync[r.id]).map((r) => r.id)));
  return shots.filter((s) => s.end > clip.start && s.start < clip.end && !!s.recording_id && playable.has(s.recording_id)).sort((a, b) => a.start - b.start);
}

/** Every recording the preview needs, once each. */
export const previewRecordings = (shots: Shot[]): string[] => [...new Set(shots.flatMap((s) => (s.recording_id ? [s.recording_id] : [])))];

/** Where to look next once `t` is reached: the cut on air, else the next one with a picture, else the first (it loops). */
export function onAir(shots: Shot[], clip: Span, t: number): { shot: Shot; t: number } | null {
  if (!shots.length) return null;
  if (t < clip.end) {
    const now = shotAt(shots, t);
    if (now) return { shot: now, t };
    const next = shots.find((s) => s.start > t && s.start < clip.end);
    if (next) return { shot: next, t: next.start };
  }
  return { shot: shots[0], t: Math.max(clip.start, shots[0].start) };
}

/** Where the recording is at `t`; a held frame's own moment. */
export const proxyTime = (project: Source, shot: Shot, t: number) => shot.hold ?? Math.max(0, toRecording(project.sync[shot.recording_id!], t));

/**
 * The crop as `object-position` across (0 to 1) for a picture filling a 9:16 box: a cover crop lines its own point p
 * up with the box's point p, so the window's left edge is p of what is left over.
 */
export function cropAt(args: { project: Source; shot: Shot; clip: Span; fps: number; t: number; framing: Record<string, Framing>; people: PeopleSamples | null }): number {
  const { project, shot, clip, fps, t, framing, people } = args;
  const rec = project.cameras.flatMap((c) => c.recordings).find((r) => r.id === shot.recording_id);
  const sync = shot.recording_id ? project.sync[shot.recording_id] : undefined;
  const m = rec && sync ? fileAt(rec.media, toRecording(sync, t)) : undefined;
  if (m?.sphere) return 0.5; // drawn in the clip's shape already, in the middle
  if (!m || !sync || !(m.width > 0) || !(m.height > 0)) return 0.5;
  const f = framingOf(shot, framing);
  const x = f.mode === "follow" && people ? pathX(cutFollowPath({ shot, clip, fps, sync, people, startX: f.x, srcW: m.width, srcH: m.height }), toRecording(sync, t)) : f.x;
  // the window in the picture's own width, not the tile's
  const w = windowAt(x, 1, m.width, m.height, m.width / m.height);
  return w.width >= 1 ? 0.5 : Math.min(1, Math.max(0, w.left / (1 - w.width)));
}

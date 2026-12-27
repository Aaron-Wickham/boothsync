/**
 * What the timeline says about the cameras: on Cuts, where each one is used; on the other steps only what is wrong
 * (it wasn't filming, its drive is away, it still has to be lined up).
 */
import type { Shot } from "../api/types";
import { fmtShort } from "./songMap";
import type { LaneInfo } from "./timeline";

/** Shorter holes are the join between two files of one camera. */
export const GAP_S = 0.5;

export interface CameraProblem {
  start: number;
  end: number;
  /** the line on screen; several cameras at once are counted */
  text: string;
  /** only which camera, for where the line has no room */
  who: string;
  /** every camera's own line, for the tooltip and a screen reader */
  all: string[];
}

export interface Span {
  start: number;
  end: number;
}

/** Where a camera has no picture inside the music. A camera with a file still to line up has none: that file may fill it. */
export function cameraGaps(lane: LaneInfo, music: Span): Span[] {
  if (lane.unsynced.length > 0) return [];
  const out: Span[] = [];
  let reach = music.start;
  for (const b of lane.blocks) {
    if (b.start > reach) out.push({ start: reach, end: Math.min(b.start, music.end) });
    reach = Math.max(reach, b.end);
    if (reach >= music.end) break;
  }
  if (reach < music.end) out.push({ start: reach, end: music.end });
  return out.filter((g) => g.end - g.start >= GAP_S);
}

const range = (s: Span) => `${fmtShort(s.start)} to ${fmtShort(s.end)}`;

/** The stretches of the music where a camera wasn't filming or its drive is away, in order; ones that overlap are one. */
export function cameraProblems(lanes: LaneInfo[], music: Span): CameraProblem[] {
  const each: (Span & { cam: string; who: string; text: string })[] = [];
  for (const l of lanes) {
    const name = l.camera.label;
    const cam = l.camera.id;
    for (const g of cameraGaps(l, music)) {
      const text =
        g.start <= music.start && g.end >= music.end
          ? `${name} wasn't filming`
          : g.start <= music.start
            ? `${name} started filming at ${fmtShort(g.end)}`
            : g.end >= music.end
              ? `${name} stopped filming at ${fmtShort(g.start)}`
              : `${name} stopped filming, ${range(g)}`;
      each.push({ ...g, cam, who: name, text });
    }
    let away: Span | null = null;
    const push = () => {
      if (away && away.end > away.start) each.push({ ...away, cam, who: name, text: `${name} is offline` });
      away = null;
    };
    for (const b of l.blocks) {
      if (!b.offline) continue;
      const s = { start: Math.max(b.start, music.start), end: Math.min(b.end, music.end) };
      if (s.end <= s.start) continue;
      if (away && s.start - (away as Span).end < GAP_S) away = { start: (away as Span).start, end: Math.max((away as Span).end, s.end) };
      else {
        push();
        away = s;
      }
    }
    push();
  }
  each.sort((a, b) => a.start - b.start);
  const out: (CameraProblem & { cams: Set<string> })[] = [];
  for (const p of each) {
    const last = out[out.length - 1];
    if (last && p.start < last.end) {
      last.end = Math.max(last.end, p.end);
      last.all.push(p.text);
      last.cams.add(p.cam);
      last.text = last.cams.size > 1 ? `${last.cams.size} cameras are missing, ${range(last)}` : last.all.join(" · ");
      if (last.cams.size > 1) last.who = `${last.cams.size} cameras`;
    } else out.push({ start: p.start, end: p.end, text: p.text, who: p.who, all: [p.text], cams: new Set([p.cam]) });
  }
  return out.map(({ start, end, text, who, all }) => ({ start, end, text, who, all }));
}

/** Cameras with a recording only a person can line up. */
export function toLineUp(lanes: LaneInfo[]): { recId: string; camera: string }[] {
  return lanes.flatMap((l) => {
    const r = l.unsynced.find((x) => l.unsyncedStatus[x.id] === "manual_required" || l.unsyncedStatus[x.id] === "failed");
    return r ? [{ recId: r.id, camera: l.camera.label }] : [];
  });
}

/** Where the video shows this camera; cuts next to each other are one span. */
export function inUse(shots: readonly Shot[], cameraId: string): Span[] {
  const out: Span[] = [];
  for (const s of shots) {
    if (s.camera_id !== cameraId) continue;
    const last = out[out.length - 1];
    if (last && s.start - last.end < 0.001) last.end = s.end;
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

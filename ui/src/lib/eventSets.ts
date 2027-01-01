/** An event's sets (boothsync.event): what a set gets, and how its edges move. Times are seconds of the event's music. */
import type { EventSetIn, EventSetView } from "../api/types";
import { lengthWords } from "./lengthWords";
import type { LaneInfo } from "./timeline";

/** engine: MIN_SET_S, ON_FROM */
export const MIN_SET_S = 10;
const ON_FROM = 0.1;
/** a camera that missed less than this of a set filmed it all */
const ALL_BUT_S = 60;
/** more than any handover: two sets that share this much are one whose end was never set */
const LONG_SHARE_S = 20 * 60;

export type Edge = "start" | "end";
type Span = Pick<EventSetView, "start" | "end">;

export const tenth = (t: number) => Math.round(t * 10) / 10;
/** the last place an edge can go */
const lastTenth = (duration: number) => Math.floor(duration * 10 + 1e-6) / 10;

/** It has its project, or is getting it: nothing about it changes here any more. */
export const locked = (s: EventSetView) => s.state === "made" || s.state === "making" || s.state === "removed";

/** How long the camera was recording during the set, where two recordings overlap counted once. */
export function filmedS(lane: LaneInfo, { start, end }: Span): number {
  let at = start;
  let sum = 0;
  for (const b of [...lane.blocks].sort((x, y) => x.start - y.start)) {
    const from = Math.max(at, b.start);
    const to = Math.min(end, b.end);
    if (to <= from) continue;
    sum += to - from;
    at = to;
  }
  return sum;
}

export function cameraOn(lane: LaneInfo, s: EventSetView): boolean {
  const got = filmedS(lane, s);
  return got > 0 && (s.cameras[lane.camera.id] ?? got >= ON_FROM * (s.end - s.start));
}

/** Why nobody can say yet what the camera filmed; null when all of it is lined up. */
function unplacedText(lane: LaneInfo): string | null {
  if (!lane.unsynced.length) return null;
  return lane.unsynced.some((r) => lane.unsyncedStatus[r.id] === "running") ? "Syncing…" : "Not synced yet";
}

/** What a camera's switch says under its name; null when it filmed the whole set. */
export function filmedText(lane: LaneInfo, s: Span): string | null {
  const got = filmedS(lane, s);
  const all = s.end - s.start;
  if (got <= 0) return unplacedText(lane) ?? "Wasn't recording";
  return all - got <= ALL_BUT_S ? null : `Filmed ${lengthWords(got)} of ${lengthWords(all)}`;
}

/** What the set still needs, in the words of its button; null when its project can be made. */
export function missing(s: EventSetView, lanes: LaneInfo[], duration: number): string | null {
  if (!s.name.trim()) return "name this set";
  if (s.start < 0 || s.end > duration + 0.05) return "keep it inside the music"; // shorter music since
  if (lanes.some((l) => cameraOn(l, s))) return null;
  if (lanes.some((l) => filmedS(l, s) > 0)) return "turn on a camera";
  return lanes.some((l) => l.unsynced.length) ? NOT_SYNCED : "no camera was recording";
}
/** `missing`, when only Sync can help */
export const NOT_SYNCED = "no camera is synced yet";

/** The set after this one and the time they share, when that is far more than a handover. */
export function longShare(s: EventSetView, sets: EventSetView[]): { next: EventSetView; s: number } | null {
  const next = inOrder(sets).find((x) => x.id !== s.id && x.start - s.start >= MIN_SET_S);
  const both = next ? Math.min(s.end, next.end) - next.start : 0;
  return next && both > LONG_SHARE_S ? { next, s: both } : null;
}

export const inOrder = (sets: EventSetView[]) => [...sets].sort((a, b) => a.start - b.start || a.end - b.end);

/** Not named by anyone yet: "Set 2". */
export const unnamed = (name: string) => /^(Set \d+)?$/.test(name.trim());

/** In the order of the night, and the ones nobody named numbered by it ("Set 1" is never the third). */
export function numbered(sets: EventSetView[]): EventSetView[] {
  const taken = new Set(sets.filter((s) => locked(s) || !unnamed(s.name)).map((s) => s.name.trim()));
  return inOrder(sets).map((s, i) => {
    if (locked(s) || !unnamed(s.name)) return s;
    let n = i + 1;
    while (taken.has(`Set ${n}`)) n++;
    taken.add(`Set ${n}`);
    return s.name === `Set ${n}` ? s : { ...s, name: `Set ${n}` };
  });
}

/** A set from `at` to where the next one starts, or to the end of the music; null where there is no room for one. */
export function newSet(sets: EventSetView[], at: number, duration: number): EventSetView | null {
  const last = lastTenth(duration);
  const start = Math.max(0, tenth(at));
  if (last - start < MIN_SET_S) return null;
  const end = Math.min(last, ...sets.map((s) => s.start).filter((t) => t - start >= MIN_SET_S));
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
  return { id, name: "", start, end, cameras: {}, project_id: null, folder: null, state: "none", on: [], not_ready: null, filmed_s: {}, progress: null, error: null, error_code: null };
}

/** The set with one edge moved to `t`: to a tenth, inside the music, never shorter than a set can be. No other set moves. */
export function moveEdge<S extends Span>(s: S, edge: Edge, t: number, duration: number): S {
  return edge === "start" ? { ...s, start: Math.max(0, Math.min(tenth(s.end - MIN_SET_S), tenth(t))) } : { ...s, end: Math.min(lastTenth(duration), Math.max(tenth(s.start + MIN_SET_S), tenth(t))) };
}

/** Whether an edge can be put just where `t` is. */
export const edgeFits = (s: Span, edge: Edge, t: number) => (edge === "start" ? s.end - tenth(t) >= MIN_SET_S - 1e-6 && t >= 0 : tenth(t) - s.start >= MIN_SET_S - 1e-6);

/** The minutes two sets share. */
export function shared(sets: EventSetView[]): Span[] {
  const out: Span[] = [];
  const s = inOrder(sets);
  let end = -Infinity;
  for (const x of s) {
    const to = Math.min(end, x.end);
    const from = Math.max(x.start, out.at(-1)?.end ?? -Infinity);
    if (to > from) out.push({ start: from, end: to });
    end = Math.max(end, x.end);
  }
  return out;
}

export const sent = ({ id, name, start, end, cameras }: EventSetView): EventSetIn => ({ id, name, start, end, cameras });

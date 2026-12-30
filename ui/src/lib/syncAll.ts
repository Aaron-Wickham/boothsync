/** Sync's "All cameras" check: every camera and the room sound against the music at one spot. */
import type { Recording, SyncResult } from "../api/types";
import { checkedByUser, placedByClock } from "./reasons";
import { toMaster, toRecording } from "./syncMap";

/** The list's "All cameras" row, where a recording's id goes. */
export const ALL = "all";

/** Where in the set the check plays: a camera that slips shows late, not at the start. */
export type PlayFrom = "start" | "middle" | "end";
export const PLAY_FROM: { value: PlayFrom; label: string }[] = [
  { value: "start", label: "Start" },
  { value: "middle", label: "Middle" },
  { value: "end", label: "End" },
];
/** How far into the stretch each one is: the very ends are often silence or a hand on the camera. */
const AT: Record<PlayFrom, number> = { start: 0.1, middle: 0.5, end: 0.9 };

export interface Placed {
  recording: Recording;
  sync: SyncResult | undefined;
}

const placed = (s: SyncResult | undefined): s is SyncResult => !!s && (s.status === "ok" || s.status === "manual" || s.status === "needs_review");

/** The music time every placed recording in `groups` (one per camera) covers together; the widest any covers when they share none. */
export function sharedSpan(groups: Placed[][], musicS: number): { start: number; end: number } | null {
  const spans = groups.flatMap((g) => {
    const own = g.filter((r) => placed(r.sync)).map((r) => [toMaster(r.sync!, 0), toMaster(r.sync!, r.recording.duration_s)] as const);
    return own.length ? [[Math.min(...own.map((s) => s[0])), Math.max(...own.map((s) => s[1]))] as const] : [];
  });
  if (!spans.length) return null;
  const top = musicS > 0 ? musicS : Math.max(...spans.map((s) => s[1]));
  const clamp = (a: number, b: number) => ({ start: Math.max(0, a), end: Math.min(top, b) });
  const all = clamp(Math.max(...spans.map((s) => s[0])), Math.min(...spans.map((s) => s[1])));
  if (all.end - all.start >= 1) return all;
  const any = clamp(Math.min(...spans.map((s) => s[0])), Math.max(...spans.map((s) => s[1])));
  return any.end > any.start ? any : null;
}

/** The music time the check plays around. */
export const playFromT = (span: { start: number; end: number }, from: PlayFrom) => span.start + (span.end - span.start) * AT[from];

/** Of a camera's recordings, the one filming at `masterT`; else the nearest placed one (its picture says it isn't filming). */
export function recordingAt<T extends Placed>(recs: T[], masterT: number): T | null {
  const ok = recs.filter((r) => placed(r.sync));
  if (!ok.length) return null;
  const gap = (r: T) => {
    const t = toRecording(r.sync!, masterT);
    return t < 0 ? -t : t > r.recording.duration_s ? t - r.recording.duration_s : 0;
  };
  return ok.reduce((a, r) => (gap(r) < gap(a) ? r : a), ok[0]);
}

/** "96% sure": how sure the match by sound is, for a camera that is in time and that nobody has decided on. */
export function sureText(recs: Placed[]): string | null {
  const matched = recs.filter((r) => r.sync?.status === "ok" && !placedByClock(r.sync) && !checkedByUser(r.sync) && r.sync.windows.length > 0);
  if (!matched.length || matched.length !== recs.length) return null;
  const least = Math.min(...matched.map((r) => r.sync!.confidence));
  return Number.isFinite(least) && least > 0 ? `${Math.min(99, Math.round(least * 100))}% sure` : null;
}

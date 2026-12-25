/**
 * The people seen in a recording, as the engine answers it. An engine from before the DJ was tracked through the
 * whole recording sends only `rate` and `samples`: then who is followed is worked out here by the rule it used,
 * so a clip opens and follows as it did before, and "This is the DJ" isn't offered (that engine can't use a pick).
 */
import type { DjSeen, PeopleBox, PeopleSamples } from "../api/types";

/** that engine's constants (footage.PRESENT_CONF, footage.DJ_SIZE, clips_framing.MATCH and LOST_S, people.LAG_S) */
const PRESENT_CONF = 0.5;
const DJ_SIZE = 0.6;
const MATCH = 0.15;
const LOST_S = 1;
const OLD_LAG_S = 0.11;

type Answer = Partial<PeopleSamples> | null | undefined;

const median = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const nearest = (boxes: PeopleBox[], off: (b: PeopleBox) => number): PeopleBox | null =>
  boxes.reduce<PeopleBox | null>((best, b) => (best === null || off(b) < off(best) ? b : best), null);

/** The DJ per sample by the old rule: the box nearest where the DJ usually stands, then whoever is nearest the last one. */
export function oldTrack(samples: PeopleBox[][], rate: number): (DjSeen | null)[] {
  const biggest = samples.flatMap((s) => {
    const sure = s.filter((b) => b.conf >= PRESENT_CONF);
    return sure.length ? [sure.reduce((a, b) => (b.w * b.h > a.w * a.h ? b : a))] : [];
  });
  if (!biggest.length) return samples.map(() => null);
  const spot = median(biggest.map((b) => b.x));
  const tall = median(biggest.map((b) => b.h));
  let last: PeopleBox | null = null;
  let seenAt = 0;
  return samples.map((s, i) => {
    const boxes = s.filter((b) => b.conf >= PRESENT_CONF && b.h >= DJ_SIZE * tall);
    const was: PeopleBox | null = last;
    let hit: PeopleBox | null = null;
    if (was && (i - seenAt) / rate <= LOST_S) {
      const off = (b: PeopleBox) => Math.abs(b.x - was.x) + Math.abs(b.w - was.w);
      const b = nearest(boxes, off);
      if (b && off(b) <= MATCH) hit = b;
    } else hit = nearest(boxes, (b) => Math.abs(b.x - spot));
    if (!hit) return null;
    last = hit;
    seenAt = i;
    const y = hit.y ?? 0.5;
    return [hit.fx ?? hit.x, hit.fy ?? y - hit.h / 4, hit.x, y, hit.w, hit.h];
  });
}

/** The engine's answer with everything the monitor reads; null when there is nothing to follow with. */
export function readPeople(p: Answer): PeopleSamples | null {
  if (!p || !Array.isArray(p.samples) || !p.rate) return null;
  if (Array.isArray(p.track)) return { rate: p.rate, lag: p.lag ?? 0, samples: p.samples, track: p.track };
  return { rate: p.rate, lag: p.lag ?? OLD_LAG_S, samples: p.samples, track: oldTrack(p.samples, p.rate), untracked: true };
}

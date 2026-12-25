/**
 * Who a click on the picture is on, when two people overlap: the engine's twin (`edit/dj_track.py`, `_clicked`),
 * which has the last word. Here the click is also asked about: when it could be either of two, both are offered.
 */
import type { PeopleBox } from "../api/types";

/** a click this far outside a box (picture widths) is still that person (half of dj_track.PIN_REACH) */
const REACH = 0.06;
/** the second person has to be this many times further from the click than the first, or it could be either */
const CLEAR = 1.5;
/** a click this near a head (in the person's own size) is as good as on it */
const ON_IT = 0.05;

/** a click on two boxes at once, further than this from the likeliest head (a chest, a shoulder), could be either */
const BODY = 0.3;

const down = (b: PeopleBox) => b.y ?? 0.5;

/** Where each person's own head is. Another's face found inside a big box is not theirs: their box's middle then. */
export function headsOf(boxes: PeopleBox[]): { x: number; y: number }[] {
  return boxes.map((b) => {
    const x = b.fx ?? b.x;
    const y = b.fy ?? down(b) - b.h / 4;
    const others = boxes.some((o) => {
      const off = Math.abs(o.x - x);
      return off < o.w / 2 && Math.abs(down(o) - y) < o.h / 2 && o.w < b.w && off < Math.abs(b.x - x);
    });
    return { x: others ? b.x : x, y };
  });
}

/** Who the point can be on (indexes into `boxes`), the likeliest first: nobody, one person, or the two it could be. */
export function whoAt(boxes: PeopleBox[], at: { x: number; y: number }): number[] {
  const heads = headsOf(boxes);
  const near = boxes
    .map((b, i) => {
      const w = Math.max(b.w, 1e-6);
      const off = Math.max(Math.abs(b.x - at.x) - b.w / 2, 0) + Math.max(Math.abs(down(b) - at.y) - b.h / 2, 0);
      const far = Math.hypot((at.x - heads[i].x) / w, (at.y - heads[i].y) / Math.max(b.h, 1e-6)) + off / w;
      return { i, off, far };
    })
    .filter((p) => p.off <= REACH)
    .sort((p, q) => p.far - q.far);
  const [first, second] = near;
  if (!second) return near.map((p) => p.i);
  if (second.far < CLEAR * Math.max(first.far, ON_IT)) return [first.i, second.i];
  const under = first.far > BODY ? near.slice(1).find((p) => p.off === 0) : undefined;
  return under ? [first.i, under.i] : [first.i];
}

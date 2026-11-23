// The TypeScript twin of engine/tests/test_clips_framing.py: the same numbers, one test for each.
import { describe, expect, it } from "vitest";
import type { PeopleBox } from "../api/types";
import { ACCEL, MAX_SPEED, clampX, djSpot, fit, followPath, headX, offsetPx, simulate } from "./framing";

const W = 5312;
const H = 2988; // GoPro 5.3K 16:9
const RATE = 4;

const box = (x: number, w = 0.1, h = 0.3, conf = 0.9): PeopleBox => ({ x, w, h, conf });
const one = (x: number, w = 0.1): PeopleBox[] => [box(x, w)];
const zoom1 = () => 1;
const fill = <T,>(n: number, v: T): T[] => Array.from({ length: n }, () => v);
const close = (a: number, b: number, rel = 1e-6) => expect(Math.abs(a - b)).toBeLessThanOrEqual(Math.max(rel * Math.abs(b), 1e-12));

describe("fit, clampX, offsetPx", () => {
  it("fit values", () => {
    close(fit(5312, 2988), 0.642570281);
    close(fit(3840, 2160), 0.888888889);
    close(fit(5312, 4648), 0.413080895);
  });

  it("clampX edges", () => {
    const lo = clampX(0, W, H, 1);
    close(lo, (0.5 * 1080) / (5312 * fit(W, H)));
    close(lo, 0.158203125);
    close(clampX(1, W, H, 1), 1 - lo);
    expect(clampX(0, W, H, 1.12)).toBeLessThan(lo); // zoomed in: the window can go further out
    expect(clampX(0.4, W, H, 1)).toBe(0.4);
    expect(clampX(0.1, 1080, 1920, 1)).toBe(0.5); // a 9:16 source fills the window: always centred
  });

  it("offsetPx", () => {
    expect(offsetPx(0.5, W, H, 1)).toBe(0);
    const scaled = 5312 * fit(W, H);
    close(offsetPx(0.3, W, H, 1), 0.2 * scaled);
    close(offsetPx(0, W, H, 1), (0.5 - clampX(0, W, H, 1)) * scaled);
    close(offsetPx(0, W, H, 1), scaled / 2 - 540); // the window's left edge on the picture's
  });
});

describe("followPath", () => {
  it("holds inside the dead zone", () => {
    const samples = Array.from({ length: 40 }, (_, i) => one(0.5 + (i % 2 ? 0.03 : -0.03))); // 10 s of sway
    const path = followPath(samples, RATE, 1, 9, 0.5, W, H, zoom1);
    expect(path).toHaveLength(2);
    const [[ta, xa], [tb, xb]] = path;
    expect([ta, tb]).toEqual([1, 9]);
    expect(xa).toBe(xb);
  });

  it("max speed", () => {
    const samples = [...fill(8, one(0.3)), ...fill(60, one(0.7))]; // a jump of 0.4 at 2 s
    const path = followPath(samples, RATE, 0, 16, 0.3, W, H, zoom1);
    expect(path[0]).toEqual([0, 0.3]);
    expect(path[path.length - 1][0]).toBe(16);
    for (let k = 1; k < path.length; k++) {
      const [ta, xa] = path[k - 1];
      const [tb, xb] = path[k];
      expect(tb).toBeGreaterThan(ta);
      expect(Math.abs(xb - xa)).toBeLessThanOrEqual(0.15 * (tb - ta) + 1e-9);
      expect(tb - ta <= 0.5 + 1e-9 || xa === xb).toBe(true); // a point every 0.5 s while moving
    }
    close(path[path.length - 1][1], 0.7); // it got there
  });

  it("moves only when leaving the middle", () => {
    // The window is 0.316 of the picture wide: 0.2 of it is 0.063. A person 0.05 off centre stays put.
    let samples = [...fill(8, one(0.5)), ...fill(20, one(0.55))];
    expect(followPath(samples, RATE, 0, 7, 0.5, W, H, zoom1)).toEqual([[0, 0.5], [7, 0.5]]);
    samples = [...fill(8, one(0.5)), ...fill(20, one(0.58))];
    const path = followPath(samples, RATE, 0, 7, 0.5, W, H, zoom1);
    close(path[path.length - 1][1], 0.58);
  });

  it("measures the dead zone in the zoomed window", () => {
    // At zoom 1.5 the window is 0.21 of the picture: 0.05 off centre is outside its middle 0.4.
    const samples = [...fill(8, one(0.5)), ...fill(20, one(0.55))];
    const path = followPath(samples, RATE, 0, 7, 0.5, W, H, () => 1.5);
    close(path[path.length - 1][1], 0.55);
  });

  it("keeps the same person", () => {
    const samples: PeopleBox[][] = [];
    for (let i = 0; i < 80; i++) {
      const t = i / RATE;
      const rightX = 0.7 - Math.min(0.25, 0.05 * t); // walks towards the left one, past the middle
      const leftX = t < 10 ? 0.3 : Math.max(0.2, 0.3 - 0.02 * (i - 40)); // steps left from 10 s
      samples.push([box(leftX, 0.1, 0.3, 0.9), box(rightX, 0.14, 0.35, 0.8)]);
    }
    const path = followPath(samples, RATE, 0, 19, 0.25, W, H, zoom1);
    expect(path[0]).toEqual([0, 0.3]);
    expect(path.filter(([t]) => t < 10).every(([, x]) => x === 0.3)).toBe(true); // the right one walking does not pull the window
    close(path[path.length - 1][1], 0.2);
  });

  it("holds when lost", () => {
    const samples = [...fill(8, one(0.3)), ...fill(12, [] as PeopleBox[]), ...fill(8, one(0.3))]; // 3 s with nobody
    const path = followPath(samples, RATE, 0, 6.75, 0.3, W, H, zoom1);
    expect(new Set(path.map(([, x]) => x))).toEqual(new Set([0.3]));
  });

  it("lost while moving: holds after a second", () => {
    // walks 0.3 -> 0.7 from 1 s, last seen at 1.75 s, then nobody for 10 s
    const samples = [...fill(4, one(0.3)), ...[0.4, 0.5, 0.6, 0.7].map((x) => one(x)), ...fill(40, [] as PeopleBox[])];
    const path = followPath(samples, RATE, 0, 11, 0.3, W, H, zoom1);
    const movedAt = path.slice(1).filter(([, x], k) => x !== path[k][1]).map(([t]) => t);
    close(Math.max(...movedAt), 2.75); // kept going for 1 s after the last sighting, then held
    // eased: from rest it gains ACCEL x a step each step (0.075 / s, then MAX_SPEED), 8 steps of 0.25 s
    close(path[path.length - 1][1], 0.3 + 0.25 * (0.3 * 0.25 + 7 * 0.15));
    expect(path[path.length - 1][1]).toBeLessThan(0.7);
  });

  it("takes the DJ again after a long loss", () => {
    // nobody within 0.15 of the person for over 1 s: the window takes the DJ again (the box nearest their spot)
    const samples = [...fill(8, one(0.3)), ...fill(60, one(0.7))];
    const path = followPath(samples, RATE, 0, 16, 0.3, W, H, zoom1);
    let i = 1;
    while (path[i][1] === path[i - 1][1]) i++;
    // last seen at 1.75 s; lost for more than 1 s at 3.0 s, so the move starts after 2.75 s
    expect(path[i - 1]).toEqual([2.75, 0.3]);
    close(path[i][1], 0.3 + 0.3 * 0.25 * 0.25); // eased: one step from rest
    close(path[path.length - 1][1], 0.7);
  });

  it("is clamped", () => {
    const path = followPath(fill(40, one(0.02)), RATE, 0, 10, 0.5, W, H, zoom1);
    const lo = clampX(0, W, H, 1);
    expect(path.every(([, x]) => x >= lo - 1e-12)).toBe(true);
    close(path[path.length - 1][1], lo);
  });

  it("nobody at all: stays at the slider", () => {
    const path = followPath(fill(20, [] as PeopleBox[]), RATE, 0, 5, 0.05, W, H, zoom1);
    const lo = clampX(0, W, H, 1);
    expect(path).toEqual([[0, lo], [5, lo]]);
  });

  it("past the samples: holds", () => {
    expect(followPath(fill(4, one(0.5)), RATE, 0, 5, 0.5, W, H, zoom1)).toEqual([[0, 0.5], [5, 0.5]]);
  });

  it("the path points reproduce the simulated path", () => {
    const person = (t: number) => {
      if (t < 1) return 0.5;
      if (t < 2) return 0.5 + 0.3 * (t - 1); // right, the window follows
      if (t < 3) return 0.8 - 0.4 * (t - 2); // back left while the window is still moving right
      return Math.max(0.05, 0.4 - 0.175 * (t - 3)); // to the left edge, then stays there
    };
    // zooms out from 7 s to 10 s: the left clamp pushes the window right
    const zoom = (t: number) => (t < 7 ? 1.6 : t > 10 ? 1.0 : 1.6 - 0.2 * (t - 7));
    const samples = Array.from({ length: 60 }, (_, i) => one(person(i / RATE)));
    const t1 = 11.9; // not on a sample: the last step is shorter
    const [times, xs] = simulate(samples, RATE, 0, t1, 0.5, W, H, zoom);
    const path = followPath(samples, RATE, 0, t1, 0.5, W, H, zoom);

    const speeds = times.slice(1).map((tb, k) => (xs[k + 1] - xs[k]) / (tb - times[k]));
    expect(speeds.slice(1).some((b, k) => speeds[k] > 0 && 0 > b)).toBe(true); // a reversal while moving
    expect(times[times.length - 1] - times[times.length - 2]).toBeLessThan(1 / RATE - 1e-9); // a partial last step
    const clamped = xs.filter((x, k) => k > 0 && x !== xs[k - 1] && x === clampX(0, W, H, zoom(times[k])));
    expect(clamped.length).toBeGreaterThanOrEqual(4); // the window moved because the clamp did
    expect(path.length).toBeLessThan(times.length); // still a compression
    const at = (t: number) => {
      for (let k = 1; k < path.length; k++) {
        const [ta, xa] = path[k - 1];
        const [tb, xb] = path[k];
        if (ta <= t && t <= tb) return tb === ta ? xa : xa + ((xb - xa) * (t - ta)) / (tb - ta);
      }
      throw new Error(`${t} outside the path`);
    };
    times.forEach((t, k) => expect(Math.abs(at(t) - xs[k]) * W).toBeLessThanOrEqual(1)); // within 1 source px everywhere

    // the engine's follow_path on these same inputs, printed by Python: the app and the export agree to the bit
    expect(path).toEqual([
      [0.0, 0.5], [1.0, 0.5], [1.25, 0.51875], [1.75, 0.59375], [2.0, 0.63125], [2.25, 0.665625], [2.5, 0.646875],
      [3.0, 0.571875], [3.5, 0.49687500000000007], [4.0, 0.4218750000000001], [4.5, 0.34687500000000016], [5.0,
      0.2718750000000002], [5.5, 0.1968750000000002], [5.75, 0.15937500000000018], [6.0, 0.12912597656250008],
      [6.25, 0.11400146484375004], [6.5, 0.106439208984375], [7.0, 0.09887695312499999], [7.25,
      0.10206653225806452], [7.5, 0.10546875], [7.75, 0.10910560344827584], [8.0, 0.11300223214285714], [8.25,
      0.11718749999999997], [8.5, 0.12169471153846152], [8.75, 0.1265625], [9.0, 0.13183593749999997], [9.25,
      0.13756793478260868], [9.5, 0.1438210227272727], [9.75, 0.15066964285714285], [10.0, 0.158203125], [11.9,
      0.158203125]
    ]);
  });
});

// M3: Follow the DJ follows the DJ (their spot and size, sure boxes only). The twin of the engine's tests.
describe("followPath: the DJ, not whoever is nearest", () => {
  const dj = (x = 0.5) => box(x, 0.2, 0.6, 0.9);
  const friend = (x: number, conf = 0.9) => box(x, 0.08, 0.25, conf); // further back: under 0.6 of the DJ's height
  const xsOf = (path: [number, number][]) => new Set(path.map(([, x]) => x));

  it("djSpot is the median of the largest sure person (the engine's dj_spot)", () => {
    expect(djSpot([[dj(0.4), friend(0.9)], [dj(0.5)], [box(0.9, 0.5, 0.9, 0.3), dj(0.6)], [], [dj(0.7)]])).toEqual([0.55, 0.6]);
    expect(djSpot([[], [box(0.5, 0.2, 0.6, 0.49)]])).toBeNull();
  });

  it("starts on the DJ, not the person nearest the slider", () => {
    const samples = fill(40, [friend(0.72), dj(0.5)]);
    expect(followPath(samples, RATE, 0, 5, 0.7, W, H, zoom1)).toEqual([[0, 0.5], [5, 0.5]]);
  });

  it("ignores unsure boxes", () => {
    const ghost = box(0.7, 0.2, 0.6, 0.3);
    const samples = [...fill(8, [ghost, dj(0.5)]), ...fill(12, [ghost]), ...fill(20, [ghost, dj(0.5)])];
    expect(xsOf(followPath(samples, RATE, 0, 9, 0.7, W, H, zoom1))).toEqual(new Set([0.5]));
  });

  it("a friend leaning in does not steal the window when the DJ is lost", () => {
    const samples = [...fill(8, [dj(0.5)]), ...fill(16, [friend(0.62)]), ...fill(16, [friend(0.62), dj(0.5)])];
    expect(xsOf(followPath(samples, RATE, 0, 9, 0.5, W, H, zoom1))).toEqual(new Set([0.5]));
  });

  it("of two people the DJ's size, the one at the DJ's spot is taken, not the one nearest the window", () => {
    const other = box(0.72, 0.2, 0.6, 0.9);
    // the DJ (spot 0.3) walks to 0.45 and their box drops out for 4 s; when both show, the DJ is taken
    const samples = [...fill(100, [dj(0.3)]), ...fill(20, [dj(0.45)]), ...fill(16, [] as PeopleBox[]), ...fill(40, [dj(0.3), other])];
    const path = followPath(samples, RATE, 25, 40, 0.5, W, H, zoom1);
    expect(path[0]).toEqual([25, 0.45]);
    close(path[path.length - 1][1], 0.3); // 0.72 is as near the window as 0.3 is far
  });

  it("with no DJ at the start the window waits at the slider and takes the DJ when seen", () => {
    const samples = [...fill(8, [friend(0.3)]), ...fill(60, [friend(0.3), dj(0.6)])];
    const path = followPath(samples, RATE, 0, 10, 0.4, W, H, zoom1);
    expect(path[0]).toEqual([0, 0.4]);
    expect(path[1]).toEqual([1.75, 0.4]); // held at the slider until the DJ shows at 2 s
    close(path[path.length - 1][1], 0.6);
  });

  it("the DJ is still followed when they walk away from their spot", () => {
    const walk = Array.from({ length: 40 }, (_, i) => [dj(Math.min(0.9, 0.5 + 0.02 * i))]); // far from their spot
    const samples = [...fill(200, [dj(0.5)]), ...walk];
    const path = followPath(samples, RATE, 50, 59.75, 0.5, W, H, zoom1);
    close(path[path.length - 1][1], clampX(0.9, W, H, 1));
  });

  it("a friend right beside the DJ is not tracked in their place", () => {
    const samples = [...fill(20, [dj(0.6)]), ...fill(20, [friend(0.62)]), ...fill(40, [dj(0.72), friend(0.62)])];
    const path = followPath(samples, RATE, 0, 19, 0.4, W, H, zoom1);
    expect(path.filter(([t]) => t < 10).every(([, x]) => x === 0.6)).toBe(true);
    close(path[path.length - 1][1], 0.72);
  });

  it("agrees with the engine to the bit", () => {
    // a friend alone, the DJ arrives, drops out beside the friend, an unsure ghost, the DJ again further over;
    // the engine's follow_path on these same inputs, printed by Python
    const samples = [
      ...fill(8, [friend(0.3)]), ...fill(20, [friend(0.3), dj(0.6)]), ...fill(12, [friend(0.62)]),
      ...fill(8, [box(0.66, 0.2, 0.6, 0.4), friend(0.62)]), ...fill(40, [dj(0.72), friend(0.62)]),
    ];
    expect(followPath(samples, RATE, 0, 20, 0.4, W, H, zoom1)).toEqual([
      [0.0, 0.4], [1.75, 0.4], [2.0, 0.41875], [2.5, 0.49374999999999997], [2.75, 0.53125], [3.0, 0.565625], [3.25,
      0.5828125], [3.5, 0.5914062499999999], [3.75, 0.595703125], [4.25, 0.6], [11.75, 0.6], [12.0, 0.61875],
      [12.25, 0.65625], [12.5, 0.688125], [12.75, 0.7040625], [13.0, 0.71203125], [13.5, 0.72], [20.0, 0.72]
    ]);
  });
});

describe("eased follow and head tracking", () => {
  it("eases in and out with no jump in speed", () => {
    const samples = [...fill(8, one(0.3)), ...fill(72, one(0.75))]; // a jump of 0.45 at 2 s
    const [times, xs] = simulate(samples, RATE, 0, 20, 0.3, W, H, zoom1);
    const v = times.slice(1).map((t, k) => (xs[k + 1] - xs[k]) / (t - times[k]));
    const moving = v.flatMap((x, k) => (x !== 0 ? [k] : []));
    expect(moving.length).toBeGreaterThan(0);
    const a = moving[0];
    const b = moving[moving.length - 1];
    expect(v[a]).toBeLessThanOrEqual(ACCEL * 0.25 + 1e-9); // starts slowly ...
    expect(Math.max(...v)).toBeLessThanOrEqual(MAX_SPEED + 1e-9);
    close(Math.max(...v), MAX_SPEED); // ... reaches full speed ...
    for (let k = a; k < b; k++) expect(v[k + 1] - v[k]).toBeLessThanOrEqual(ACCEL * 0.25 + 1e-9);
    for (let k = b - 3; k < b; k++) expect(v[k + 1]).toBeLessThanOrEqual(v[k] + 1e-12); // ... and slows into the stop
    close(xs[xs.length - 1], 0.75);
  });

  it("follows the face when the people check found one", () => {
    const b = { x: 0.5, w: 0.2, h: 0.6, conf: 0.9, fx: 0.62, fy: 0.3 } as PeopleBox;
    const path = followPath(fill(40, [b]), RATE, 0, 9, 0.5, W, H, zoom1);
    close(path[0][1], 0.62);
    close(path[path.length - 1][1], 0.62);
    expect(headX(box(0.4, 0.2, 0.6))).toBe(0.4); // no face: the box's centre
  });
});

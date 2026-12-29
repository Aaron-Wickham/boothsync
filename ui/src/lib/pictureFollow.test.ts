// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CLOSE_S, PictureFollower } from "./pictureFollow";

/** A video whose jumps take `took` seconds to land, then plays at 1×. */
function fake(took: number) {
  let base = 0;
  let from = 0;
  let now = 0;
  let paused = true;
  let landing = 0;
  let jumps = 0;
  const v = {
    get currentTime() {
      return paused || now < landing ? base : base + (now - from);
    },
    set currentTime(t: number) {
      base = t;
      landing = from = now + took;
      jumps++;
    },
    get paused() {
      return paused;
    },
    get seeking() {
      return now < landing;
    },
    play() {
      paused = false;
      from = Math.max(now, landing);
    },
  };
  return { v, at: (t: number) => (now = t), jumps: () => jumps };
}

describe("PictureFollower", () => {
  const run = (took: number, seconds: number, shift: (t: number) => number = () => 0) => {
    const f = fake(took);
    const p = new PictureFollower(f.v);
    let err = 0;
    for (let i = 0; i < seconds * 60; i++) {
      const t = i / 60;
      f.at(t);
      const want = 90 + (t % 8) + shift(t);
      p.tick(want, t, 2000);
      err = want - f.v.currentTime;
    }
    return { err, jumps: f.jumps(), p };
  };
  it("lands on the frame however long a jump takes, and then leaves the picture alone", () => {
    for (const took of [0.03, 0.09, 0.14]) {
      const r = run(took, 6);
      expect(Math.abs(r.err), `${took}`).toBeLessThan(CLOSE_S + 0.02);
      expect(r.jumps).toBeLessThanOrEqual(4);
    }
  });
  it("aims ahead when the loop goes round: one jump each time, already right", () => {
    const first = run(0.09, 7.9).jumps;
    const later = run(0.09, 15.9);
    expect(later.jumps - first).toBeLessThanOrEqual(2);
    expect(Math.abs(later.err)).toBeLessThan(CLOSE_S + 0.02);
  });
  it("stays put outside the recording", () => {
    const f = fake(0.03);
    new PictureFollower(f.v).tick(-1, 0, 100);
    expect(f.jumps()).toBe(0);
    expect(f.v.paused).toBe(true);
  });
});

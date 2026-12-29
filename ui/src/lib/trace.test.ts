// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SyncResult } from "../api/types";
import { toMaster } from "./syncMap";
import { traceX } from "./trace";

const sync = { offset_s: -64.68, drift_ppm: 17.8, nudge_s: 0 } as SyncResult;
const win = { start: 100, end: 104 };
const W = 800;
const xs = (t: number) => ((t - win.start) / (win.end - win.start)) * W;
const camSpan = (s: SyncResult) => ({ masterStart: toMaster(s, 128), masterEnd: toMaster(s, 132) });

describe("traceX", () => {
  it("uses the left edge of point k for both traces", () => {
    const m = { masterStart: 100, masterEnd: 104 };
    expect(traceX(m, 0, 400, xs)).toBe(0);
    expect(traceX(m, 100, 400, xs)).toBeCloseTo(200, 9);
    // a camera span that starts and ends at the same master times lands on the same x
    const c = { masterStart: 100, masterEnd: 104 };
    for (const i of [0, 7, 399]) expect(traceX(c, i, 400, xs)).toBe(traceX(m, i, 400, xs));
  });

  it("a nudge moves only the camera, by exactly the mapped amount", () => {
    const master = { masterStart: 100, masterEnd: 104 };
    const nudge = 2 * (1001 / 30000);
    const before = camSpan(sync);
    const after = camSpan({ ...sync, nudge_s: nudge });
    for (const i of [0, 50, 399]) {
      // the master's points sit where they did before the nudge: 2 px per point from x = 0
      expect(traceX(master, i, 400, xs)).toBeCloseTo(i * (W / 400), 9);
      const dx = traceX(after, i, 400, xs) - traceX(before, i, 400, xs);
      expect(dx).toBeCloseTo((nudge / (win.end - win.start)) * W, 6);
    }
  });
});

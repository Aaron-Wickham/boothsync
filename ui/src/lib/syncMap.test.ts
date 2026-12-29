// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SyncResult } from "../api/types";
import { toMaster, toRecording } from "./syncMap";

// Same numbers as the Python test_mapping_inverse / test_nudge_shifts_mapping.
const sync = (over: Partial<SyncResult> = {}): SyncResult => ({
  offset_s: 1.5,
  drift_ppm: -20,
  confidence: 0.9,
  status: "ok",
  windows: [],
  nudge_s: 0.25,
  reasons: [],
  decision_rev: 0,
  accepted_overlaps: [],
  ...over,
});

describe("syncMap", () => {
  it("round-trips recording time through master time", () => {
    const s = sync();
    for (const t of [0, 1, 100, 3600.123]) {
      expect(toRecording(s, toMaster(s, t))).toBeCloseTo(t, 9);
    }
  });

  it("applies offset and drift without nudge", () => {
    expect(toMaster(sync({ nudge_s: 0 }), 100)).toBeCloseTo(1.5 + 100 * (1 - 20e-6), 9);
  });

  it("includes the nudge in the offset", () => {
    expect(toMaster(sync(), 10) - toMaster(sync({ nudge_s: 0 }), 10)).toBeCloseTo(0.25, 9);
    expect(toMaster(sync({ nudge_s: 0.29 }), 0) - toMaster(sync({ nudge_s: 0.25 }), 0)).toBeCloseTo(0.04, 9);
  });
});

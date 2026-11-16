import { describe, expect, it } from "vitest";
import type { SyncResult } from "../api/types";
import { cam, job, project, rec, sync } from "../test/fixtures";
import {
  cameraRange,
  continueGateText,
  defaultCheckPoint,
  driftFrames,
  driftText,
  frameS,
  nudgeQueue,
  nudgeText,
  offsetFromMarks,
  optimistic,
  queueBusy,
  rerunPlan,
  residuals,
  reviewOrder,
  rowStatus,
  summaryCounts,
  windowAround,
  type NudgeQueueState,
} from "./syncReview";

const NTSC = { num: 30000, den: 1001 };
const s = (over: Partial<SyncResult>): SyncResult => ({ ...sync("ok"), ...over });

describe("frames and drift", () => {
  it("one frame at 29.97 is 1001/30000 s", () => {
    expect(frameS(NTSC)).toBe(1001 / 30000);
  });
  it("drift frames = ppm·1e-6·duration·fps", () => {
    expect(driftFrames(50, 3600, NTSC)).toBeCloseTo(5.3946, 4);
  });
  it("drift text for 50 ppm over 3600 s at 29.97 fps shows 5.4 frames", () => {
    expect(driftText(50, 3600, NTSC)).toBe("+50.0 ppm · 5.4 f");
  });
  it("drift text keeps the sign and uses a real minus", () => {
    expect(driftText(-17.8, 1491, NTSC)).toBe("−17.8 ppm · −0.8 f");
  });
  it("nudge text in frames and ms", () => {
    expect(nudgeText(2 * (1001 / 30000), NTSC)).toBe("+2 f nudge (+66.7 ms)");
    expect(nudgeText(-0.01, NTSC)).toBe("−0.3 f nudge (−10.0 ms)");
    expect(nudgeText(0, NTSC)).toBe("No nudge");
  });
});

describe("check points", () => {
  const fitted = s({
    offset_s: -64.68,
    drift_ppm: 20,
    windows: [
      { rec_t: 4, offset_s: -64.68 + 4 * 20e-6, score: 0.9, inlier: true },
      { rec_t: 34, offset_s: -64.68 + 34 * 20e-6 + 0.004, score: 0.7, inlier: true },
      { rec_t: 64, offset_s: -64.5, score: 0.2, inlier: false },
      { rec_t: 94, offset_s: -64.68 + 94 * 20e-6 - 0.002, score: 0.8, inlier: true },
    ],
  });

  it("residual is the window offset minus the fitted line (nudge ignored)", () => {
    const r = residuals({ ...fitted, nudge_s: 0.5 });
    expect(r[0]).toBeCloseTo(0, 9);
    expect(r[1]).toBeCloseTo(0.004, 9);
    expect(r[2]).toBeCloseTo(-64.5 - (-64.68 + 64 * 20e-6), 9);
    expect(r[3]).toBeCloseTo(-0.002, 9);
  });

  it("default check point is the lowest-scoring inlier", () => {
    expect(defaultCheckPoint(fitted.windows)).toBe(1);
  });
  it("falls back to the lowest score when nothing is an inlier, and -1 with no windows", () => {
    expect(defaultCheckPoint(fitted.windows.map((w) => ({ ...w, inlier: false })))).toBe(2);
    expect(defaultCheckPoint([])).toBe(-1);
  });

  it("4 s window centred on a master time", () => {
    expect(windowAround(100)).toEqual({ start: 98, end: 102 });
  });

  it("camera range maps the master window into recording time and clips to the recording", () => {
    const sy = s({ offset_s: -60, drift_ppm: 0 });
    expect(cameraRange(sy, { start: 98, end: 102 }, 1000)).toEqual({ recStart: 158, recEnd: 162 });
    // the recording starts at master 10: the first 2 s of the window have no camera
    const late = s({ offset_s: 10 });
    expect(cameraRange(late, { start: 8, end: 12 }, 1000)).toEqual({ recStart: 0, recEnd: 2 });
    expect(cameraRange(late, { start: 0, end: 4 }, 1000)).toBeNull();
    expect(cameraRange(late, { start: 1008, end: 1012 }, 1000)).toEqual({ recStart: 998, recEnd: 1000 });
  });
});

describe("offset from marks", () => {
  it("is master mark minus camera mark", () => {
    expect(offsetFromMarks(1122.3, 1129.55)).toBeCloseTo(-7.25, 9);
  });
});

describe("nudge queue", () => {
  const base = s({ offset_s: -7.25, nudge_s: 0 });
  const idle: NudgeQueueState = nudgeQueue(undefined, { type: "init" });

  it("enqueues optimistically on top of the current result", () => {
    let q = nudgeQueue(idle, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "enqueue", delta: 0.01, current: base });
    expect(queueBusy(q)).toBe(true);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(0.02, 9);
    expect(q.pending).toEqual([0.01, 0.01]);
  });

  it("sends one at a time and confirms each from the server", () => {
    let q = nudgeQueue(idle, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "enqueue", delta: 0.02, current: base });
    q = nudgeQueue(q, { type: "sent" });
    expect(q.inFlight).toBe(true);
    q = nudgeQueue(q, { type: "ok", result: { ...base, nudge_s: 0.01 } });
    expect(q.inFlight).toBe(false);
    expect(q.pending).toEqual([0.02]);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(0.03, 9);
    expect(q.settling).toBe(false);
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "ok", result: { ...base, nudge_s: 0.03 } });
    expect(q.settling).toBe(true);
    expect(queueBusy(q)).toBe(true);
    q = nudgeQueue(q, { type: "settled" });
    expect(queueBusy(q)).toBe(false);
  });

  it("rolls back to the last confirmed result on failure and keeps the lost nudges for Retry", () => {
    let q = nudgeQueue(idle, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "enqueue", delta: 0.02, current: base });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "ok", result: { ...base, nudge_s: 0.01 } });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "fail", error: "disk full" });
    expect(q.error).toBe("disk full");
    expect(q.pending).toEqual([]);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(0.01, 9);
    q = nudgeQueue(q, { type: "retry" });
    expect(q.error).toBeNull();
    expect(q.pending).toEqual([0.02]);
  });

  it("a new nudge after a failure clears the error and drops the lost ones", () => {
    let q = nudgeQueue(idle, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "fail", error: "x" });
    q = nudgeQueue(q, { type: "enqueue", delta: -0.01, current: base });
    expect(q.error).toBeNull();
    expect(q.pending).toEqual([-0.01]);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(-0.01, 9);
  });
});

describe("review order and statuses", () => {
  const p = project({
    cameras: [
      cam("Cam 1", [rec("a"), rec("b")], "c1"),
      cam("Cam 2", [rec("c"), rec("d"), rec("e")], "c2"),
      cam("Cam 3", [rec("f")], "c3"),
    ],
    sync: {
      a: sync("ok", 0.95),
      b: sync("ok", 0.6),
      c: sync("needs_review", 0.4),
      d: sync("manual", 1),
      e: sync("manual_required", 0),
    },
  });

  it("sorts needs offset, needs review, failed, not synced, set by hand, then synced by lowest confidence", () => {
    const failed = new Set(["a"]);
    expect(reviewOrder(p, failed)).toEqual(["e", "c", "a", "f", "d", "b"]);
  });

  it("row status: a running or failed sync job wins over the stored result", () => {
    expect(rowStatus(sync("ok"), job("j", { kind: "sync", target: "a", status: "running" }))).toBe("running");
    expect(rowStatus(sync("ok"), job("j", { kind: "sync", target: "a", status: "queued" }))).toBe("running");
    expect(rowStatus(sync("ok"), job("j", { kind: "sync", target: "a", status: "failed" }))).toBe("failed");
    expect(rowStatus(sync("needs_review"), job("j", { kind: "sync", target: "a", status: "done" }))).toBe("needs_review");
    expect(rowStatus(undefined, undefined)).toBe("pending");
  });

  it("summary counts by status", () => {
    expect(summaryCounts(p, [])).toEqual({ manual_required: 1, needs_review: 1, failed: 0, running: 0, pending: 1, synced: 3 });
  });

  it("re-run plan counts what it replaces and skips set-by-hand and offline", () => {
    const q = project({
      cameras: [cam("Cam 1", [rec("a"), rec("b"), rec("o", { offline: true })], "c1"), cam("Cam 2", [rec("d")], "c2")],
      sync: { a: { ...sync("ok"), nudge_s: 0.03 }, b: sync("needs_review"), d: sync("manual") },
    });
    const plan = rerunPlan(q);
    expect(plan).toEqual({ count: 2, nudges: 1, manualKept: 1, needsConfirm: true });
    expect(plan && rerunPlan(project({ cameras: [cam("Cam 1", [rec("a")], "c1")], sync: { a: sync("ok") } }))).toEqual({
      count: 1, nudges: 0, manualKept: 0, needsConfirm: false,
    });
  });

  it("continue gate names what still needs review", () => {
    expect(
      continueGateText([
        { camera: "Cam 3", file: "GX010051" },
        { camera: "Cam 2", file: "GX010044" },
      ]),
    ).toBe("2 recordings still need review: Cam 3 GX010051, Cam 2 GX010044. Continue anyway?");
    expect(continueGateText([{ camera: "Cam 3", file: "GX010051" }])).toBe(
      "1 recording still needs review: Cam 3 GX010051. Continue anyway?",
    );
  });
});

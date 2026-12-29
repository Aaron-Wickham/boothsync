// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { SyncResult } from "../api/types";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { reasonText } from "./reasons";
import {
  cameraRange,
  continueGateLines,
  continueGateTitle,
  defaultCheckPoint,
  driftFrames,
  frameS,
  lacksAudioTrack,
  nudgeQueue,
  cameraCheck,
  detailsRows,
  movedText,
  movesPhrase,
  nextToReview,
  startsSentence,
  startsText,
  syncStrip,
  rerunConfirmLines,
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

  it("a held key is the save that is out and one more, whatever the repeats", () => {
    let q = nudgeQueue(idle, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "sent" });
    for (let i = 0; i < 15; i++) q = nudgeQueue(q, { type: "enqueue", delta: 0.01, current: base });
    expect(q.pending).toEqual([0.01, 0.15]);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(base.nudge_s + 0.16, 9);
    q = nudgeQueue(q, { type: "ok", result: { ...base, nudge_s: 0.01 } });
    expect(q.pending).toEqual([0.15]);
    // that one may be on its way before the next press is known about: it is never added to
    q = nudgeQueue(q, { type: "enqueue", delta: 0.01, current: base });
    expect(q.pending).toEqual([0.15, 0.01]);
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

  it("continue gate names each recording and what it still needs, short, with no 'review'", () => {
    const lines = continueGateLines([
      { camera: "Cam 3", file: null, need: "offset" },
      { camera: "Cam 2", file: "GX010044", need: "listen" },
      { camera: "Cam 4", file: null, need: "failed" },
      { camera: "Cam 5", file: null, need: "unreachable" },
    ]);
    expect(lines).toEqual(["Cam 3 · needs lining up", "Cam 2 GX010044 · needs a look", "Cam 4 · couldn't sync", "Cam 5 · offline"]);
    expect(lines.join(" ")).not.toMatch(/review/i);
    expect(continueGateTitle([{ camera: "Cam 3" }, { camera: "Cam 2" }])).toBe("2 cameras still need you");
    expect(continueGateTitle([{ camera: "Cam 3" }])).toBe("1 camera still needs you");
    expect(continueGateTitle([{ camera: "Cam 2" }, { camera: "Cam 2" }])).toBe("2 recordings still need you");
  });
});

// ---- review fixes (task 13 round 2) ----------------------------------------------
import {
  auditionRanges,
  cycleZoom,
  frameTicks,
  jumpPoint,
  nextOutlier,
  pointKey,
  residualMark,
  slateText,
  ZOOMS,
} from "./syncReview";

describe("audition clip ranges", () => {
  it("maps the master window to recording time through offset, nudge and drift", () => {
    const sy = s({ offset_s: -60, nudge_s: 0.02, drift_ppm: 100 });
    const r = auditionRanges(sy, 100, 4);
    expect(r.master).toEqual({ start: 98, end: 102 });
    const k = 1 + 100e-6;
    expect(r.camera!.start).toBeCloseTo((98 - (-60 + 0.02)) / k, 9);
    // same length as the master clip so both loop on the same samples
    expect(r.camera!.end - r.camera!.start).toBeCloseTo(4, 9);
  });
  it("keeps a negative start: the engine pads it with silence, so both clips stay aligned", () => {
    const r = auditionRanges(s({ offset_s: 10 }), 0.5, 4);
    expect(r.master).toEqual({ start: -1.5, end: 2.5 });
    expect(r.camera).toEqual({ start: -11.5, end: -7.5 });
  });
  it("plays at least 1 s when zoomed in, and no camera clip without a mapping", () => {
    expect(auditionRanges(null, 50, 0.25)).toEqual({ master: { start: 49.5, end: 50.5 }, camera: null });
  });
});

describe("zoom and frame ticks", () => {
  it("cycles 4 s, 1 s, 250 ms both ways", () => {
    expect(ZOOMS).toEqual([4, 1, 0.25]);
    expect(cycleZoom(4, 1)).toBe(1);
    expect(cycleZoom(0.25, 1)).toBe(4);
    expect(cycleZoom(4, -1)).toBe(0.25);
  });
  it("frame boundaries inside a window at the project rate", () => {
    const ticks = frameTicks({ start: 10, end: 10.1 }, NTSC);
    const f = 1001 / 30000;
    expect(ticks.length).toBe(3);
    expect(ticks[0]).toBeCloseTo(Math.ceil(10 / f) * f, 9);
    expect(ticks.every((t) => t >= 10 && t <= 10.1)).toBe(true);
  });
});

describe("check point navigation", () => {
  const ws = [0, 1, 2, 3, 4, 5].map((i) => ({ rec_t: i * 30 + 4, offset_s: 0, score: 0.9, inlier: i !== 2 && i !== 4 }));
  it("first, middle and last", () => {
    expect(jumpPoint(ws, "first")).toBe(0);
    expect(jumpPoint(ws, "middle")).toBe(3);
    expect(jumpPoint(ws, "last")).toBe(5);
  });
  it("next and previous outlier, wrapping", () => {
    expect(nextOutlier(ws, 0, 1)).toBe(2);
    expect(nextOutlier(ws, 2, 1)).toBe(4);
    expect(nextOutlier(ws, 4, 1)).toBe(2);
    expect(nextOutlier(ws, 3, -1)).toBe(2);
    expect(nextOutlier(ws.map((w) => ({ ...w, inlier: true })), 1, 1)).toBe(-1);
  });
  it("marks residuals beyond ±1 frame as clamped", () => {
    const f = 1001 / 30000;
    expect(residualMark(0, f)).toEqual({ y: 0.5, clamped: 0 });
    expect(residualMark(5 * f, f)).toEqual({ y: 0, clamped: 1 });
    expect(residualMark(-f, f)).toEqual({ y: 1, clamped: 0 });
    expect(residualMark(-1.5 * f, f).clamped).toBe(-1);
  });
  it("the point key ignores nudges and status, not a new fit", () => {
    const a = s({ offset_s: 1, drift_ppm: 2, windows: ws });
    expect(pointKey({ ...a, nudge_s: 0.5, status: "needs_review" })).toBe(pointKey(a));
    expect(pointKey({ ...a, offset_s: 1.001 })).not.toBe(pointKey(a));
    expect(pointKey(undefined)).toBe("none");
  });
});

describe("copy", () => {
  it("slate copy before the first and after the last frame", () => {
    expect(slateText(-3, 100)).toBe("Camera hadn't started yet (3.0 s before its first frame)");
    expect(slateText(102.25, 100)).toBe("Camera had stopped (2.3 s after its last frame)");
    expect(slateText(50, 100)).toBeNull();
  });
});


describe("nudge queue release after a failure", () => {
  const base = s({ offset_s: -7.25, nudge_s: 0 });
  it("dismiss keeps the confirmed view until a refetch settles it", () => {
    let q = nudgeQueue(undefined, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "ok", result: { ...base, nudge_s: 0.01 } });
    q = nudgeQueue(q, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "fail", error: "x" });
    q = nudgeQueue(q, { type: "dismiss" });
    expect(q.error).toBeNull();
    expect(queueBusy(q)).toBe(true);
    expect(q.settling).toBe(true);
    expect(optimistic(q)?.nudge_s).toBeCloseTo(0.01, 9);
    q = nudgeQueue(q, { type: "settled" });
    expect(queueBusy(q)).toBe(false);
  });
  it("a failure asks for a refetch too", () => {
    let q = nudgeQueue(undefined, { type: "enqueue", delta: 0.01, current: base });
    q = nudgeQueue(q, { type: "sent" });
    q = nudgeQueue(q, { type: "fail", error: "x" });
    expect(q.settling).toBe(true);
  });
});

describe("cameraCheck: one fact per camera", () => {
  const at = (id: string, status: SyncResult["status"] | null, over: Partial<SyncResult> = {}, syncJob: ReturnType<typeof job> | null = null, r = rec(id)) => ({
    recording: r,
    sync: status ? { ...sync(status), ...over } : undefined,
    syncJob: syncJob ?? undefined,
  });
  it("says each state in plain words, green only when it is in time", () => {
    expect(cameraCheck([at("a", "ok")])).toMatchObject({ dot: "ok", text: "In time" });
    expect(cameraCheck([at("a", "manual")])).toMatchObject({ dot: "ok", text: "In time" });
    expect(cameraCheck([at("a", "needs_review")])).toMatchObject({ dot: "review", text: "Not sure about this one" });
    expect(cameraCheck([at("a", "manual_required")])).toMatchObject({ dot: "review", text: "Needs lining up" });
    const silent = rec("a", { media: [{ ...rec("x").media[0], has_audio: false }] });
    expect(cameraCheck([at("a", "manual_required", {}, null, silent)]).text).toBe("No sound, needs lining up");
    expect(cameraCheck([at("a", null)])).toMatchObject({ dot: "offline", text: "Not synced yet" });
    expect(cameraCheck([at("a", null, {}, null, rec("a", { offline: true }))]).text).toBe("File missing");
    expect(cameraCheck([at("a", "ok", {}, null, rec("a", { offline: true }))])).toMatchObject({ dot: "offline", text: "File missing" });
    expect(cameraCheck([at("a", null, {}, job("j", { kind: "sync", target: "a", status: "failed" }))])).toMatchObject({ dot: "failed", text: "Couldn't sync" });
    expect(cameraCheck([at("a", null, {}, job("j", { kind: "sync", target: "a", status: "queued" }))]).text).toBe("Waiting to sync");
    expect(cameraCheck([at("a", null, {}, job("j", { kind: "sync", target: "a", status: "running", progress: 0.42 }))])).toMatchObject({ dot: "running", text: "Syncing 42%" });
  });
  it("a camera with several recordings speaks for the one that needs you, and opens it", () => {
    expect(cameraCheck([at("a", "ok"), at("b", "needs_review")])).toMatchObject({ text: "Not sure about this one", recId: "b" });
  });
  it("placed from the clock alone is never a green 'In time'", () => {
    const reasons: SyncResult["reasons"] = [{ code: "placed_by_clock", short: "s", detail: "d", level: "info" }];
    expect(cameraCheck([at("a", "ok", { reasons })])).toMatchObject({ dot: "offline", text: "Placed by its clock" });
    expect(cameraCheck([at("a", "ok", { reasons }), at("b", "ok")]).text).toBe("In time");
  });
});

describe("plain words", () => {
  const R = (status: SyncResult["status"], over: Partial<SyncResult> = {}): SyncResult => ({ ...sync(status), ...over });
  it("lacksAudioTrack: any file without audio, not just the first", () => {
    const m0 = rec("x").media[0];
    expect(lacksAudioTrack(rec("r4", { media: [m0, { ...m0, has_audio: false }] }))).toBe(true);
    expect(lacksAudioTrack(rec("r5"))).toBe(false);
  });
  it("startsText", () => {
    expect(startsText(0.0004)).toBe("With the music");
    expect(startsText(-64.68)).toBe("1:05 before the music");
    expect(startsText(4500)).toBe("1:15:00 after the music");
    expect(startsText(7.25)).toBe("7.3 s after the music");
    expect(startsText(-0.5)).toBe("0.5 s before the music");
    expect(startsSentence(7.25)).toBe("This camera starts 7.3 s after the music");
    expect(startsSentence(0)).toBe("This camera starts with the music");
    // under 0.05 s it would round to "0.0 s": with the master
    expect(startsText(0.049)).toBe("With the music");
    expect(startsText(-0.049)).toBe("With the music");
    expect(startsSentence(-0.03)).toBe("This camera starts with the music");
    expect(startsText(0.06)).toBe("0.1 s after the music");
  });
  it("movedText", () => {
    const f = 1001 / 30000;
    expect(movedText(0, NTSC)).toBe("Not moved yet.");
    expect(movedText(2 * f, NTSC)).toBe("Moved 2 frames later.");
    expect(movedText(-f, NTSC)).toBe("Moved 1 frame earlier.");
    expect(movedText(0.01, NTSC)).toBe("Moved 10 ms later.");
    expect(movedText(-0.01, NTSC)).toBe("Moved 10 ms earlier.");
    // under 0.5 ms it would read "Moved 0 ms"
    expect(movedText(0.0004, NTSC)).toBe("Not moved yet.");
    expect(movedText(-0.0004, NTSC)).toBe("Not moved yet.");
    expect(movedText(0.0006, NTSC)).toBe("Moved 1 ms later.");
  });
  it("detailsRows", () => {
    const s = R("ok", { confidence: 0.95, drift_ppm: 38.1, nudge_s: 0.01, offset_s: -1.5, windows: [{ rec_t: 0, offset_s: 0, score: 1, inlier: true }, { rec_t: 1, offset_s: 0, score: 1, inlier: false }] });
    expect(detailsRows(s, 3000, NTSC)).toEqual([
      ["How sure", "95%"],
      ["Slip", "About 3 frames over the whole recording"],
      ["Spots checked", "1 of 2"],
      ["In numbers", "Start −0:00:01.500 · moved +10 ms"],
    ]);
    expect(detailsRows(R("ok", { drift_ppm: 1 }), 100, NTSC)[1][1]).toBe("None");
    expect(detailsRows(R("ok", { drift_ppm: 6 }), 3000, NTSC)[1][1]).toBe("About 1 frame over the whole recording");
  });
  it("syncStrip", () => {
    const z = { cameras: 3, attention: 0, needsOffset: 0, failed: 0, running: 0, notSynced: 0, unreachable: 0, noMaster: false, etaMin: null };
    const body = "Play each one and check that the picture matches the music.";
    // attention: no primary; Continue goes through the soft gate
    expect(syncStrip({ ...z, attention: 1 })).toEqual({ title: "1 camera needs a look", body, action: null, enabled: true, reason: "" });
    expect(syncStrip({ ...z, attention: 3 }).title).toBe("3 cameras need a look");
    expect(syncStrip({ ...z, attention: 3, needsOffset: 1 }).title).toBe("1 camera needs lining up, 2 need a look");
    expect(syncStrip({ ...z, attention: 1, needsOffset: 1 }).title).toBe("1 camera needs lining up");
    // failed syncs are not "a look"
    const f = syncStrip({ ...z, attention: 2, failed: 1 });
    expect(f.title).toBe("1 camera needs a look, 1 couldn't sync");
    expect(f.body).toBe("Press Try again on the ones that couldn't sync. Play the others and check.");
    expect(syncStrip({ ...z, attention: 2, failed: 2 }).title).toBe("2 cameras couldn't sync");
    expect(syncStrip({ ...z, attention: 3, needsOffset: 1, failed: 1 }).title).toBe("1 camera needs lining up, 1 needs a look, 1 couldn't sync");
    // running or reachable-but-never-synced blocks Continue first, whatever needs attention
    const ar = syncStrip({ ...z, attention: 2, needsOffset: 1, running: 4, etaMin: 3 });
    expect(ar).toMatchObject({ title: "1 camera needs lining up, 1 needs a look", action: null, enabled: false, reason: "Waiting for sync" });
    expect(ar.body).toBe(`${body} Syncing 4 cameras… About 3 min left.`);
    const an = syncStrip({ ...z, attention: 1, notSynced: 2 });
    expect(an).toMatchObject({ action: null, enabled: false, reason: "2 cameras not synced yet." });
    expect(an.body).toBe(`${body} 2 cameras not synced yet.`);
    expect(syncStrip({ ...z, running: 2, etaMin: 3 })).toEqual({ title: "Lining up 2 cameras with the music…", body: "About 3 min left. You can check the ones that are done.", action: "continue", enabled: false, reason: "Waiting for sync" });
    expect(syncStrip({ ...z, running: 1, notSynced: 2 }).reason).toBe("Waiting for sync");
    expect(syncStrip({ ...z, running: 1 }).title).toBe("Lining up 1 camera with the music…");
    // never synced and nothing running: Sync all is the strip's action
    expect(syncStrip({ ...z, notSynced: 2 })).toEqual({ title: "2 cameras not synced yet", body: "Sync all to start.", action: "sync", enabled: false, reason: "2 cameras not synced yet." });
    // never synced but out of reach: no block, the soft gate
    // with nothing left to listen to, the strip's Continue is the accent (still through the soft gate)
    expect(syncStrip({ ...z, unreachable: 1 })).toEqual({
      title: "1 camera can't sync",
      body: "Its drive is offline or it has no files. Reconnect it on Import, or continue without it.",
      action: "continue",
      enabled: true,
      reason: "",
    });
    // no master: say so first; nothing blocks
    expect(syncStrip({ ...z, noMaster: true, unreachable: 3, attention: 1 })).toEqual({ title: "Add the music first", body: "Every camera syncs to it.", action: "master", enabled: true, reason: "" });
    // in time but on a drive that isn't there: never "All … in time"
    expect(syncStrip({ ...z, offline: 3 })).toEqual({ title: "3 cameras have files missing", body: "Connect their drives, or continue without them.", action: "continue", enabled: true, reason: "" });
    expect(syncStrip({ ...z, offline: 1 }).title).toBe("1 camera has files missing");
    expect(syncStrip(z)).toEqual({ title: "All 3 cameras are in time with the music", body: "Next, check where the drops land.", action: "continue", enabled: true, reason: "" });
  });
  it("rerunConfirmLines says what a re-run does, one short line each", () => {
    expect(rerunConfirmLines({ count: 2, nudges: 1, manualKept: 1, needsConfirm: true })).toEqual(["2 recordings", "1 recording's moves replaced", "1 start time set by hand kept"]);
    expect(rerunConfirmLines({ count: 3, nudges: 2, manualKept: 0, needsConfirm: true })).toEqual(["3 recordings", "2 recordings' moves replaced"]);
    expect(rerunConfirmLines({ count: 1, nudges: 0, manualKept: 0, needsConfirm: false })).toEqual(["1 recording"]);
  });
  it("nextToReview", () => {
    const order = ["a", "b", "c", "d"];
    expect(nextToReview(order, "a", new Set(["c", "d"]))).toBe("c");
    expect(nextToReview(order, "d", new Set(["b", "d"]))).toBe("b");
    expect(nextToReview(order, "b", new Set(["b"]))).toBeNull();
    expect(nextToReview(order, "b", new Set())).toBeNull();
  });
});

describe("old words stay out of the main view", () => {
  const P = project({ cameras: [cam("Cam A", [rec("r1")])] });
  const reason = (short: string) => ({ code: "low_agreement", short, detail: "d", level: "warn" }) as SyncResult["reasons"][number];
  it("the engine's 'Check points disagree' reads 'Spots along the recording disagree'", () => {
    expect(reasonText(reason("Check points disagree"), P)).toBe("Spots along the recording disagree");
    expect(reasonText(reason("Short clip, few check points"), P)).toBe("Short clip: check it's in time");
    expect(reasonText(reason("Overlaps another clip"), P)).toBe("Overlaps another clip");
  });
  it("movesPhrase says frames, never ms", () => {
    const f = 1001 / 30000;
    const NTSC = { num: 30000, den: 1001 };
    expect(movesPhrase(2 * f, NTSC)).toBe("2 frames later");
    expect(movesPhrase(-f, NTSC)).toBe("1 frame earlier");
    expect(movesPhrase(0.05, NTSC)).toBe("about 1 frame later");
    expect(movesPhrase(-0.01, NTSC)).toBe("a little earlier");
  });
});

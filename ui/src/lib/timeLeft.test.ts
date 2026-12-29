// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Job } from "../api/types";
import { job } from "../test/fixtures";
import { batchOf, batchTime, jobLeft, leftText, minutesText, steadyEnd, wholeMinutes } from "./timeLeft";

const run = (id: string, kind: Job["kind"], began: number, progress: number, work_s = 2700) => job(id, { kind, target: id, status: "running", progress, created_at: 0, started_at: began, work_s });
const wait = (id: string, kind: Job["kind"], work_s = 2700) => job(id, { kind, target: id, status: "queued", progress: 0, created_at: 0, work_s });
const lefts = (jobs: Job[], now: number) => new Map(jobs.filter((j) => j.status === "running").map((j) => [j.id, jobLeft(j, [], now)]));

describe("one job's time left", () => {
  it("goes by its whole run, so it is right straight after the window reloads", () => {
    expect(jobLeft(run("a", "proxy", 0, 0.25), [], 300)).toBe(900);
  });
  it("says nothing while it is new or hasn't moved", () => {
    expect(jobLeft(run("a", "proxy", 0, 0.2), [], 8)).toBeNull();
    expect(jobLeft(run("a", "proxy", 0, 0), [], 60)).toBeNull();
  });
  it("follows a change of pace: half on the last while, half on the run so far", () => {
    // 300 s for the first half, then 10% in 30 s: 300 s left by the run, 120 s by the last 30 s
    const left = jobLeft(run("a", "proxy", 0, 0.6), [{ t: 300, p: 0.5 }], 330) as number;
    expect(left).toBeCloseTo((220 + 120) / 2);
  });
  it("without a start from the engine, counts from the first it saw", () => {
    const j = job("a", { kind: "proxy", status: "running", progress: 0.6 });
    expect(jobLeft(j, [{ t: 0, p: 0.5 }], 15)).toBeCloseTo(60);
  });
});

describe("the whole batch", () => {
  it("counts the waiting ones: four previews, two at a time, take two turns", () => {
    const jobs = [run("a", "proxy", 0, 0.5), run("b", "proxy", 0, 0.5), wait("c", "proxy"), wait("d", "proxy")];
    const t = batchTime(jobs, lefts(jobs, 600), 600);
    expect(t.left).toBeCloseTo(600 + 1200);
    expect(t.done).toBeCloseTo(0.25);
  });
  it("counts a bigger picture as more work", () => {
    const big: Job = { ...run("a", "proxy", 0, 0.5), weight: 2 };
    const wait = (weight: number) => job("b", { kind: "proxy", status: "queued", work_s: big.work_s, weight });
    const left = (weight: number) => batchTime([big, { ...big, id: "c" }, wait(weight)], new Map([["a", 600], ["c", 600]]), 600).left as number;
    expect(left(2) - 600).toBeCloseTo(2 * (left(1) - 600));
  });

  it("adds what each preview starts when it is done", () => {
    const jobs: Job[] = [{ ...run("a", "proxy", 0, 0.5), then: ["video", "people"] }];
    const all = batchTime(jobs, lefts(jobs, 600), 600).left as number;
    const checks = batchTime([{ ...jobs[0], then: ["video"] }], lefts(jobs, 600), 600).left as number;
    expect(checks).toBeGreaterThan(600);
    expect(all).toBeGreaterThan(checks);
    expect(batchTime(jobs, lefts(jobs, 600), 600, ["proxy"]).left).toBeCloseTo(600);
  });
  it("jobs in different lanes run side by side", () => {
    const jobs = [run("a", "analyze", 0, 0.5), run("s", "sync", 0, 0.9)];
    expect(batchTime(jobs, lefts(jobs, 100), 100).left).toBeCloseTo(100);
  });
  it("says nothing while a part of it can't be known", () => {
    const jobs = [run("a", "proxy", 0, 0.5), job("r", { kind: "render", status: "queued" })];
    expect(batchTime(jobs, lefts(jobs, 100), 100)).toEqual({ left: null, done: null });
  });
  it("one job alone is as far as its own bar", () => {
    const jobs = [run("a", "render", 0, 0.4)];
    expect(batchTime(jobs, lefts(jobs, 100), 100).done).toBeCloseTo(0.4);
  });
  it("counts what this batch already finished, not an earlier one's", () => {
    const old = job("o", { status: "done", created_at: 0, started_at: 0, ended_at: 50 });
    const done = job("d", { status: "done", created_at: 100, started_at: 100, ended_at: 160 });
    const now = job("n", { status: "running", created_at: 101, started_at: 160 });
    expect(batchOf([old, done, now]).map((j) => j.id)).toEqual(["d", "n"]);
  });
});

describe("how it reads", () => {
  it("counts down steadily: a small change of mind isn't shown, a big one is", () => {
    const end = steadyEnd(undefined, 600, 0);
    expect(steadyEnd(end, 560, 60)).toBe(end); // 620 against 600
    expect(steadyEnd(end, 900, 60)).toBe(960);
    expect(steadyEnd(end, 30, 700)).toBe(730); // it ran past the promise
  });
  it("words", () => {
    expect([10, 50, 95, 600].map(wholeMinutes)).toEqual([0, 1, 2, 10]);
    expect([0, 1, 59, 60, 75].map(minutesText)).toEqual(["less than a minute", "1 min", "59 min", "1 h", "1 h 15 min"]);
    expect([0, 3].map(leftText)).toEqual(["Less than a minute left", "About 3 min left"]);
  });
});

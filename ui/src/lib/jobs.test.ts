import { describe, expect, it } from "vitest";
import { cam, job, project, rec } from "../test/fixtures";
import { estimateEta, groupJobs, jobsForProject, jobTitle, overallPct } from "./jobs";

describe("estimateEta", () => {
  it("shows nothing before 20 s of data", () => {
    expect(estimateEta([{ t: 0, done: 0, total: 10 }, { t: 19_000, done: 5, total: 10 }])).toBeNull();
    expect(estimateEta([{ t: 0, done: 0, total: 10 }])).toBeNull();
  });
  it("rounds remaining/rate to whole minutes after 20 s", () => {
    // 3 of 10 units in 30 s -> 7 left at 0.1/s = 70 s -> ~1 min
    expect(estimateEta([{ t: 0, done: 0, total: 10 }, { t: 30_000, done: 3, total: 10 }])).toBe(1);
    // 1 of 10 in 60 s -> 9 left at 1/60 per s = 540 s -> 9 min
    expect(estimateEta([{ t: 0, done: 0, total: 10 }, { t: 60_000, done: 1, total: 10 }])).toBe(9);
  });
  it("has no estimate when nothing moved", () => {
    expect(estimateEta([{ t: 0, done: 2, total: 10 }, { t: 40_000, done: 2, total: 10 }])).toBeNull();
  });
});

describe("overallPct and groupJobs", () => {
  const jobs = [
    job("a", { status: "running", progress: 0.5 }),
    job("b", { status: "queued", progress: 0 }),
    job("c", { status: "done", progress: 1 }),
    job("d", { status: "failed", progress: 0.2, error: "boom" }),
    job("e", { status: "cancelled" }),
  ];
  it("is the mean progress of queued and running jobs", () => {
    expect(overallPct(jobs)).toBe(25);
    expect(overallPct([])).toBe(0);
  });
  it("groups running, queued, failed, cancelled and done", () => {
    const g = groupJobs(jobs);
    expect(g.running.map((j) => j.id)).toEqual(["a"]);
    expect(g.queued.map((j) => j.id)).toEqual(["b"]);
    expect(g.failed.map((j) => j.id)).toEqual(["d"]);
    expect(g.cancelled.map((j) => j.id)).toEqual(["e"]);
    expect(g.done.map((j) => j.id)).toEqual(["c"]);
  });
  it("drops a failed or cancelled job once a newer job exists for the same kind and target (A)", () => {
    const g = groupJobs([
      job("old", { kind: "sync", target: "r1", status: "failed" }),
      job("oldc", { kind: "proxy", target: "r1", status: "cancelled" }),
      job("new", { kind: "sync", target: "r1", status: "queued" }),
      job("newp", { kind: "proxy", target: "r1", status: "running" }),
    ]);
    expect(g.failed).toEqual([]);
    expect(g.cancelled).toEqual([]);
  });
  it("keeps only the last 5 done jobs", () => {
    const many = Array.from({ length: 8 }, (_, i) => job(`d${i}`, { status: "done" }));
    expect(groupJobs(many).done.map((j) => j.id)).toEqual(["d3", "d4", "d5", "d6", "d7"]);
    expect(groupJobs(many).doneCount).toBe(8);
  });
});

describe("jobTitle", () => {
  const p = project({ cameras: [cam("Cam 1", [rec("r1", { files: ["/x/GX010021.MP4", "/x/GX020021.MP4"] })], "c1")] });
  it("reads Kind · camera · recording label", () => {
    expect(jobTitle(job("1", { kind: "proxy", target: "r1" }), p)).toBe("Proxy · Cam 1 · GX010021");
    expect(jobTitle(job("2", { kind: "sync", target: "r1" }), p)).toBe("Sync · Cam 1 · GX010021");
    expect(jobTitle(job("3", { kind: "import", target: "c1" }), p)).toBe("Import · Cam 1");
    expect(jobTitle(job("4", { kind: "probe", target: null }), p)).toBe("Probe");
  });
  it("names place jobs by their camera's clock", () => {
    expect(jobTitle(job("5", { kind: "place", target: "c1" }), p)).toBe("Clock check · Cam 1");
  });
  it("names the project's music analysis job", () => {
    expect(jobTitle(job("6", { kind: "analyze", target: "master" }), p)).toBe("Music analysis");
  });
  it("adds the folder when a camera has the same file name twice", () => {
    const dup = project({
      cameras: [cam("Cam 1", [rec("a", { files: ["/x/Card A/GX010001.MP4"] }), rec("b", { files: ["/x/Card B/GX010001.MP4"] })], "c1")],
    });
    expect(jobTitle(job("6", { kind: "proxy", target: "b" }), dup)).toBe("Proxy · Cam 1 · GX010001 (Card B)");
  });
});

describe("jobsForProject", () => {
  it("drops jobs whose recording or camera was removed, so a removed recording's failure stops counting", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1")], "c1")] });
    const jobs = [
      job("p1", { kind: "proxy", target: "r1", status: "failed" }),
      job("p2", { kind: "proxy", target: "gone", status: "failed" }),
      job("s2", { kind: "sync", target: "gone", status: "failed" }),
      job("v2", { kind: "video", target: "gone", status: "failed" }),
      job("i1", { kind: "import", target: "c1", status: "done" }),
      job("i2", { kind: "import", target: "c9", status: "failed" }),
      job("a1", { kind: "analyze", target: "master", status: "failed" }),
    ];
    expect(jobsForProject(jobs, p).map((j) => j.id)).toEqual(["p1", "i1", "a1"]);
    expect(groupJobs(jobsForProject(jobs, p)).failed.map((j) => j.id)).toEqual(["p1", "a1"]);
  });

  it("keeps the same array when nothing is dropped, and everything without a project", () => {
    const jobs = [job("p1", { kind: "proxy", target: "r1" })];
    expect(jobsForProject(jobs, project({ cameras: [cam("Cam 1", [rec("r1")])] }))).toBe(jobs);
    expect(jobsForProject(jobs, null)).toBe(jobs);
  });
});

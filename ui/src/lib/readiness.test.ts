import { describe, expect, it } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { readiness } from "./readiness";

const done = { r1: sync("ok") };

describe("readiness", () => {
  it("rule 1: no master", () => {
    const r = readiness(project({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")])] }), []);
    expect(r.ready).toBe(false);
    expect(r.reason).toBe("Set the master audio to start syncing");
  });

  it("rule 2: no cameras or no recordings", () => {
    expect(readiness(project(), []).reason).toBe("Add a camera and its footage");
    expect(readiness(project({ cameras: [cam("Cam 1", [])] }), []).ready).toBe(false);
  });

  it("rule 3: counts waiting proxies and syncs", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2"), rec("r3")])], sync: { r3: sync("pending") } });
    const r = readiness(p, []);
    expect(r.reason).toBe("Waiting on 1 proxy and 3 syncs");
    expect([r.proxyDone, r.syncDone, r.proxyTotal]).toEqual([2, 0, 3]);
  });

  it("is ready when every recording has a proxy and a sync result, whatever its status", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("needs_review") } });
    expect(readiness(p, [])).toMatchObject({ ready: true, reason: "" });
  });

  it("rule 4: failed jobs are named when nothing else is pending", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })])] });
    const r = readiness(p, [job("j1", { kind: "proxy", target: "r1", status: "failed", error: "ffmpeg" })]);
    expect(r).toMatchObject({ ready: false, failed: 1, reason: "1 failed. See the jobs list", reasonOpensJobs: true });
  });

  it("skips offline recordings without a proxy and says so", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2", { offline: true, proxy_path: null })])], sync: done });
    expect(readiness(p, [])).toMatchObject({ ready: true, skipped: 1, reason: "1 offline recording skipped", proxyTotal: 1 });
  });
});

import { describe, expect, it } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { readiness } from "./readiness";

const done = { r1: sync("ok") };

describe("readiness", () => {
  it("rule 1: no master", () => {
    const r = readiness(project({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")])] }), []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("Set the master audio to start syncing");
  });

  it("rule 2: no cameras or no recordings", () => {
    expect(readiness(project(), []).reason.text).toBe("Add a camera and its footage");
    expect(readiness(project({ cameras: [cam("Cam 1", [])] }), []).ready).toBe(false);
  });

  it("rule 3: counts waiting proxies and syncs", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2"), rec("r3")])], sync: { r3: sync("pending") } });
    const r = readiness(p, [job("a", { kind: "proxy", target: "r1" }), job("b", { kind: "sync", target: "r2" }), job("c", { kind: "sync", target: "r3" })]);
    expect(r.reason.text).toBe("Waiting on 1 proxy and 3 syncs");
    expect([r.proxyDone, r.syncDone, r.proxyTotal]).toEqual([2, 0, 3]);
  });

  it("is ready when every recording has a proxy and a sync result, whatever its status", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("needs_review") } });
    expect(readiness(p, [])).toMatchObject({ ready: true, reason: { text: "", action: null, note: "" } });
  });

  it("rule 4: failed jobs are named when nothing else is pending", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })])] });
    const r = readiness(p, [job("j1", { kind: "proxy", target: "r1", status: "failed", error: "ffmpeg" })]);
    expect(r).toMatchObject({ ready: false, failed: 1, reason: { text: "1 failed", action: "jobs", note: "" } });
  });

  it("skips offline recordings without a proxy and says so", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2", { offline: true, proxy_path: null })])], sync: done });
    expect(readiness(p, [])).toMatchObject({ ready: true, skipped: 1, reason: { text: "", note: "1 offline recording skipped" }, proxyTotal: 1 });
  });

  it("never says 0 failed: with nothing running or failed it says nothing is running", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2")], "c1")], sync: { r1: sync("pending") } });
    const r = readiness(p, []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("Nothing is running for 2 recordings. Re-add the files or check the jobs list");
    expect(r.reason.action).toBeNull();
  });

  it("keeps the skipped note apart from a failed reason", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r9", { offline: true, proxy_path: null })], "c1")] });
    const r = readiness(p, [job("j1", { kind: "proxy", target: "r1", status: "failed" })]);
    expect(r.reason).toEqual({ text: "1 failed", action: "jobs", note: "1 offline recording skipped" });
  });

  it("is not ready when every recording is offline", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { offline: true })], "c1")], sync: { r1: sync("ok") } });
    const r = readiness(p, []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("All recordings are offline. Connect the drive.");
  });

  it("counts only ok and set-by-hand as synced, and tallies what needs the user", () => {
    const p = project({
      cameras: [cam("Cam 1", [rec("r1"), rec("r2"), rec("r3"), rec("r4")], "c1")],
      sync: { r1: sync("ok"), r2: sync("needs_review"), r3: sync("manual_required"), r4: sync("manual") },
    });
    expect(readiness(p, [])).toMatchObject({ ready: true, syncDone: 2, syncTotal: 4, needsReview: 1, needsOffset: 1 });
  });
});

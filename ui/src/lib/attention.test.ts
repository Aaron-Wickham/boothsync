// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { allSynced, attentionCount, failedSyncTargets } from "./attention";

const p = project({
  cameras: [cam("Cam 1", [rec("r1"), rec("r2")]), cam("Cam 2", [rec("r3"), rec("r4")])],
  sync: { r1: sync("ok"), r2: sync("needs_review"), r3: sync("manual_required"), r4: sync("manual") },
});

describe("attention", () => {
  it("counts review + manual_required + failed sync jobs, once per recording", () => {
    expect(attentionCount(p, [])).toBe(2);
    expect(attentionCount(p, [job("j", { kind: "sync", target: "r1", status: "failed" })])).toBe(3);
    expect(attentionCount(p, [job("j", { kind: "sync", target: "r2", status: "failed" })])).toBe(2);
    expect(attentionCount(p, [job("j", { kind: "proxy", target: "r1", status: "failed" })])).toBe(2);
  });
  it("is allSynced only when every recording is ok or manual", () => {
    expect(allSynced(p)).toBe(false);
    const done = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("ok"), r2: sync("manual") } });
    expect(allSynced(done)).toBe(true);
    expect(allSynced(project())).toBe(false);
  });

  it("only counts a failed sync job when it is the latest for that recording (A)", () => {
    const failed = job("j1", { kind: "sync", target: "r1", status: "failed" });
    const retried = job("j2", { kind: "sync", target: "r1", status: "done" });
    expect(attentionCount(p, [failed, retried])).toBe(2);
    expect(attentionCount(p, [failed, job("j3", { kind: "sync", target: "r1", status: "queued" })])).toBe(2);
    expect(attentionCount(p, [retried, failed])).toBe(3);
    expect([...failedSyncTargets([failed, retried])]).toEqual([]);
    expect([...failedSyncTargets([failed])]).toEqual(["r1"]);
  });
});

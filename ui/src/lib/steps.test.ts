import { describe, expect, it } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { projectSteps, STEP_PATHS } from "./steps";

const byId = (steps: ReturnType<typeof projectSteps>) => Object.fromEntries(steps.map((s) => [s.id, s]));

describe("projectSteps", () => {
  it("lists the six steps with their links", () => {
    const steps = projectSteps("x", project(), [], "/p/x/import", "");
    expect(steps.map((s) => s.id)).toEqual(["import", "sync", "drops", "cuts", "motion", "clips"]);
    expect(steps.map((s) => s.label)).toEqual(["Import", "Sync", "Drops", "Cuts", "Motion", "Clips"]);
    expect(steps.map((s) => s.href)).toEqual([
      "/p/x/import",
      "/p/x/sync",
      "/p/x/timeline?step=drops",
      "/p/x/timeline?step=cuts",
      "/p/x/timeline?step=motion",
      "/p/x/timeline?step=clips",
    ]);
    expect(STEP_PATHS.map((p) => `/p/x/${p}`)).toEqual(steps.map((s) => s.href));
  });

  it("an empty project marks no step done; Import is current on /import", () => {
    for (const p of [project(), project({ cameras: [cam("Cam 1", [])] })]) {
      const steps = projectSteps("x", p, [], "/p/x/import", "");
      expect(steps.filter((s) => s.state === "done")).toEqual([]);
      expect(byId(steps).import.state).toBe("current");
      expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    }
  });

  it("ready and all synced: Import and Sync are done; the other four never are", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("ok"), r2: sync("manual") } });
    const s = byId(projectSteps("x", p, [], "/p/x/timeline", ""));
    expect(s.import.state).toBe("done");
    expect(s.sync.state).toBe("done");
    expect(s.drops.state).toBe("current");
    for (const id of ["cuts", "motion", "clips"]) expect(s[id].state).toBe("next");
  });

  it("Sync is done over usable recordings: an offline or failed-proxy one is skipped; none usable is not done", () => {
    const p = project({
      cameras: [cam("Cam 1", [rec("r1"), rec("r2", { offline: true, proxy_path: null }), rec("r3", { proxy_path: null })])],
      sync: { r1: sync("ok") },
    });
    const failed = [job("j", { kind: "proxy", target: "r3", status: "failed" })];
    expect(byId(projectSteps("x", p, failed, "/p/x/import", "")).sync.state).toBe("done");
    expect(byId(projectSteps("x", p, [], "/p/x/import", "")).sync.state).toBe("next");
    const none = project({ cameras: [cam("Cam 1", [rec("r1", { offline: true }), rec("r2", { proxy_path: null })])], sync: { r1: sync("ok") } });
    const allFailed = [job("j", { kind: "proxy", target: "r2", status: "failed" })];
    expect(byId(projectSteps("x", none, allFailed, "/p/x/import", "")).sync.state).toBe("next");
  });

  it("one needing a listen: Sync carries a review badge and names the count; not done", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("ok"), r2: sync("needs_review") } });
    const s = byId(projectSteps("x", p, [], "/p/x/import", ""));
    expect(s.sync).toMatchObject({ state: "next", name: "Sync, 1 needs attention", badge: { text: "1", tone: "review" } });
    const two = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("manual_required"), r2: sync("needs_review") } });
    expect(byId(projectSteps("x", two, [], "/p/x/import", "")).sync).toMatchObject({ name: "Sync, 2 need attention", badge: { text: "2" } });
  });

  it("no attention: Sync has no badge and no name override", () => {
    const s = byId(projectSteps("x", project(), [], "/p/x/import", ""));
    expect(s.sync.badge).toBeUndefined();
    expect(s.sync.name).toBeUndefined();
  });

  it("on /timeline the ?step= is current, Drops by default", () => {
    expect(byId(projectSteps("x", project(), [], "/p/x/timeline", "?step=cuts")).cuts.state).toBe("current");
    expect(byId(projectSteps("x", project(), [], "/p/x/timeline", "?step=clips")).clips.state).toBe("current");
    const plain = projectSteps("x", project(), [], "/p/x/timeline", "");
    expect(byId(plain).drops.state).toBe("current");
    expect(plain.filter((s) => s.state === "current")).toHaveLength(1);
    expect(byId(projectSteps("x", project(), [], "/p/x/timeline", "?step=bogus")).drops.state).toBe("current");
    expect(byId(projectSteps("x", project(), [], "/p/x/sync", "")).sync.state).toBe("current");
  });
});

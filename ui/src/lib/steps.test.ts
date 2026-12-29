// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cam, job, project, rec, sync } from "../test/fixtures";
import { projectSteps, STEP_PATHS } from "./steps";
import { clipOfPath, stepOfPath, stepOfSearch } from "./timelineStep";

const byId = (steps: ReturnType<typeof projectSteps>) => Object.fromEntries(steps.map((s) => [s.id, s]));

describe("projectSteps", () => {
  it("lists the eight steps with their links", () => {
    const steps = projectSteps("x", project(), [], "/p/x/import");
    expect(steps.map((s) => s.id)).toEqual(["import", "sync", "drops", "cuts", "motion", "colour", "export", "clips"]);
    expect(steps.map((s) => s.label)).toEqual(["Import", "Sync", "Drops", "Cuts", "Motion", "Color", "Export", "Clips"]);
    expect(steps.map((s) => s.href)).toEqual([
      "/p/x/import",
      "/p/x/sync",
      "/p/x/drops",
      "/p/x/cuts",
      "/p/x/motion",
      "/p/x/colour",
      "/p/x/export",
      "/p/x/clips",
    ]);
    expect(STEP_PATHS.map((p) => `/p/x/${p}`)).toEqual(steps.map((s) => s.href));
  });

  it("an empty project marks no step done; Import is current on /import", () => {
    for (const p of [project(), project({ cameras: [cam("Cam 1", [])] })]) {
      const steps = projectSteps("x", p, [], "/p/x/import");
      expect(steps.filter((s) => s.state === "done")).toEqual([]);
      expect(byId(steps).import.state).toBe("current");
      expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    }
  });

  it("ready and all synced: Import and Sync are done; the other four are not while their status is unknown", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("ok"), r2: sync("manual") } });
    const s = byId(projectSteps("x", p, [], "/p/x/drops"));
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
    expect(byId(projectSteps("x", p, failed, "/p/x/import")).sync.state).toBe("done");
    expect(byId(projectSteps("x", p, [], "/p/x/import")).sync.state).toBe("next");
    const none = project({ cameras: [cam("Cam 1", [rec("r1", { offline: true }), rec("r2", { proxy_path: null })])], sync: { r1: sync("ok") } });
    const allFailed = [job("j", { kind: "proxy", target: "r2", status: "failed" })];
    expect(byId(projectSteps("x", none, allFailed, "/p/x/import")).sync.state).toBe("next");
  });

  it("one needing a look: Sync carries a review badge and names the count; not done", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("ok"), r2: sync("needs_review") } });
    const s = byId(projectSteps("x", p, [], "/p/x/import"));
    expect(s.sync).toMatchObject({ state: "next", name: "Sync, 1 needs attention", badge: { text: "1", tone: "review" } });
    const two = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")])], sync: { r1: sync("manual_required"), r2: sync("needs_review") } });
    expect(byId(projectSteps("x", two, [], "/p/x/import")).sync).toMatchObject({ name: "Sync, 2 need attention", badge: { text: "2" } });
  });

  it("no attention: Sync has no badge and no name override", () => {
    const s = byId(projectSteps("x", project(), [], "/p/x/import"));
    expect(s.sync.badge).toBeUndefined();
    expect(s.sync.name).toBeUndefined();
  });

  it("the step route is current", () => {
    for (const id of ["drops", "cuts", "motion", "colour", "export", "clips"]) {
      const steps = projectSteps("x", project(), [], `/p/x/${id}`);
      expect(byId(steps)[id].state).toBe("current");
      expect(steps.filter((s) => s.state === "current")).toHaveLength(1);
    }
    expect(byId(projectSteps("x", project(), [], "/p/x/sync")).sync.state).toBe("current");
    expect(projectSteps("x", project(), [], "/p/x/elsewhere").filter((s) => s.state === "current")).toEqual([]);
  });

  it("Drops: done when its progress says so, a to-check count badge while items remain; unknown is neither", () => {
    const unknown = byId(projectSteps("x", project(), [], "/p/x/import"));
    expect(unknown.drops).toMatchObject({ state: "next" });
    expect(unknown.drops.badge).toBeUndefined();
    const todo = byId(projectSteps("x", project(), [], "/p/x/import", { dropsProgress: { done: false, todo: 3 } }));
    expect(todo.drops).toMatchObject({ state: "next", name: "Drops, 3 to check", badge: { text: "3", tone: "review" } });
    const one = byId(projectSteps("x", project(), [], "/p/x/import", { dropsProgress: { done: false, todo: 1 } }));
    expect(one.drops.name).toBe("Drops, 1 to check");
    const done = byId(projectSteps("x", project(), [], "/p/x/import", { dropsProgress: { done: true, todo: 0 } }));
    expect(done.drops.state).toBe("done");
    expect(done.drops.badge).toBeUndefined();
    // the step you are on stays current, and keeps its check once it is done
    expect(byId(projectSteps("x", project(), [], "/p/x/drops", { dropsProgress: { done: true, todo: 0 } })).drops).toMatchObject({ state: "current", done: true });
    expect(byId(projectSteps("x", project(), [], "/p/x/drops", { dropsProgress: { done: false, todo: 2 } })).drops.done).toBeUndefined();
  });

  it("Cuts and Motion are done once an edit exists; Clips only once every clip is exported", () => {
    const yes = byId(projectSteps("x", project(), [], "/p/x/import", { hasEdit: true }));
    expect([yes.cuts.state, yes.motion.state, yes.clips.state]).toEqual(["done", "done", "next"]);
    expect(byId(projectSteps("x", project(), [], "/p/x/import", { clipsDone: true })).clips.state).toBe("done");
    expect(byId(projectSteps("x", project(), [], "/p/x/clips/c1", { clipsDone: true })).clips.state).toBe("current");
    const no = byId(projectSteps("x", project(), [], "/p/x/import", { hasEdit: false }));
    expect([no.cuts.state, no.motion.state]).toEqual(["next", "next"]);
  });
});

describe("the Export step", () => {
  it("is done when the Timeline says the export is done, not when an edit merely exists", () => {
    expect(byId(projectSteps("x", project(), [], "/p/x/import", { hasEdit: true })).export.state).toBe("next");
    expect(byId(projectSteps("x", project(), [], "/p/x/import", { exportDone: true })).export.state).toBe("done");
    expect(byId(projectSteps("x", project(), [], "/p/x/export", { exportDone: true })).export.state).toBe("current");
    expect(byId(projectSteps("x", project(), [], "/p/x/import")).export.href).toBe("/p/x/export");
  });
  it("is the seventh key, after Color; Clips the eighth", () => {
    expect(STEP_PATHS.slice(5)).toEqual(["colour", "export", "clips"]);
  });
});

describe("timeline steps", () => {
  it("names the step of a path, null off the four routes", () => {
    expect(stepOfPath("/p/x/drops")).toBe("drops");
    expect(stepOfPath("/p/x/clips")).toBe("clips");
    expect(stepOfPath("/p/x/clips/c1")).toBe("clips"); // one clip open
    expect(clipOfPath("/p/x/clips/c1")).toBe("c1");
    expect(clipOfPath("/p/x/clips")).toBeNull();
    expect(stepOfPath("/p/x/cuts/c1")).toBeNull();
    expect(stepOfPath("/p/x/export")).toBe("export");
    expect(stepOfPath("/p/x/colour")).toBe("colour");
    expect(stepOfPath("/p/x/cuts/")).toBe("cuts");
    expect(stepOfPath("/p/x/timeline")).toBeNull();
    expect(stepOfPath("/p/x/sync")).toBeNull();
    expect(stepOfPath("/")).toBeNull();
  });

  it("reads an old ?step= link", () => {
    expect(stepOfSearch("?step=motion")).toBe("motion");
    expect(stepOfSearch("?step=bogus")).toBeNull();
    expect(stepOfSearch("")).toBeNull();
  });
});

describe("the marks are the same on every screen", () => {
  it("a finished step is done whichever step is open", () => {
    const status = { dropsProgress: { done: true, todo: 0 }, hasEdit: true, exportDone: false, clipsDone: false };
    const marks = STEP_PATHS.map((path) => projectSteps("x", project(), [], `/p/x/${path}`, status).map((s) => s.state === "done" || !!s.done));
    for (const m of marks) expect(m).toEqual(marks[0]);
    expect(marks[0].slice(2)).toEqual([true, true, true, true, false, false]);
  });
});

import { act, render, renderHook, waitFor } from "@testing-library/react";
import { memo, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, Job } from "../api/types";
import { cam, job, project, rec } from "../test/fixtures";

const h = vi.hoisted(() => ({ handler: null as null | ((e: unknown) => void), own: { out: 0, settledAt: null as number | null } }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.handler = fn) }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { getProject: vi.fn(), projectJobs: vi.fn(), listProjects: vi.fn() }, ownChanges: () => h.own };
});
import { api, ApiError } from "../api/client";
import { tellOffline } from "./offline";
import { laneData } from "./timeline";
import { JOB_BATCH_MS, JobsContext, ProjectContext, useProject, useProjectContext, useProjectCore, useProjectJobs, type ProjectCoreValue } from "./useProject";

const getProject = vi.mocked(api.getProject);
const projectJobs = vi.mocked(api.projectJobs);
const p1 = () => project({ cameras: [cam("Cam 1", [rec("r1")], "c1")] });
const running = (progress: number, over: Partial<Job> = {}) => job("a", { kind: "proxy", target: "r1", status: "running", progress, ...over });
const send = (e: EngineEvent) => act(async () => void h.handler!(e));
const tick = (j: Job) => send({ type: "job", job: j });

describe("a folder that goes while the project is open", () => {
  it("a save that finds it gone makes the screen say so; the read that follows doesn't ask again", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([]);
    const { result } = renderHook(() => useProject("p1"));
    await waitFor(() => expect(result.current.project).not.toBeNull());
    getProject.mockImplementation(async () => {
      tellOffline(); // as the client does for any request
      throw new ApiError(404, "project_offline", "");
    });
    const before = getProject.mock.calls.length;
    await act(async () => tellOffline());
    await waitFor(() => expect(result.current.offline).toBe(true));
    expect(result.current.project).not.toBeNull();
    expect(getProject.mock.calls.length).toBe(before + 1);
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  h.handler = null;
  h.own = { out: 0, settledAt: null };
  getProject.mockImplementation(async () => p1());
  projectJobs.mockResolvedValue([running(0.1)]);
});
afterEach(() => vi.useRealTimers());

async function mount() {
  const hook = renderHook(() => useProject("p1"));
  await waitFor(() => expect(hook.result.current.project).not.toBeNull());
  await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
  return hook;
}

describe("useProject: job events are batched (U2)", () => {
  it("a burst of progress ticks is one update, drawn within the batch time; nothing is lost", async () => {
    const hook = await mount();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await tick(running(0.2)); // shows at once, or with the batch if the list has only just loaded
    await act(async () => void vi.advanceTimersByTime(JOB_BATCH_MS * 2)); // let that settle, and the batch time pass
    const seen = hook.result.current.jobs;
    expect(seen[0].progress).toBe(0.2);
    await tick(running(0.3));
    const afterFirst = hook.result.current.jobs;
    expect(afterFirst[0].progress).toBe(0.3); // leading edge: no wait when the last draw is old enough
    for (const p of [0.4, 0.5, 0.6, 0.7]) await tick(running(p));
    expect(hook.result.current.jobs).toBe(afterFirst); // held: four ticks, no update yet
    await act(async () => void vi.advanceTimersByTime(JOB_BATCH_MS));
    expect(hook.result.current.jobs[0].progress).toBe(0.7); // one update, with the newest
    expect(seen).not.toBe(hook.result.current.jobs);
  });

  it("a job changing state is never held back", async () => {
    const hook = await mount();
    await tick(running(0.2));
    await tick(running(0.3));
    await tick(running(1, { status: "done" }));
    expect(hook.result.current.jobs[0].status).toBe("done");
    expect(hook.result.current.jobStatuses[0].status).toBe("done");
  });

  it("jobStatuses keeps its identity through progress and changes with a state", async () => {
    const hook = await mount();
    const before = hook.result.current.jobStatuses;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const p of [0.2, 0.3, 0.4]) {
      await tick(running(p));
      await act(async () => void vi.advanceTimersByTime(JOB_BATCH_MS));
    }
    expect(hook.result.current.jobs[0].progress).toBe(0.4);
    expect(hook.result.current.jobStatuses).toBe(before);
    await tick(running(0.4, { status: "failed", error: "boom" }));
    expect(hook.result.current.jobStatuses).not.toBe(before);
    expect(hook.result.current.jobStatuses[0].status).toBe("failed");
  });

  it("lane data is the same array while only progress moves, and new when a job changes state", async () => {
    const p = p1();
    const a = laneData(p, [running(0.1)]);
    expect(laneData(p, [running(0.9)])).toBe(a);
    expect(laneData(p, [running(1, { status: "done" })])).not.toBe(a);
  });
});

describe("useProject: fewer reads (U3)", () => {
  it("a read that brings the same project keeps the same object", async () => {
    const hook = await mount();
    const before = hook.result.current.project;
    await act(async () => void (await hook.result.current.refetch()));
    expect(getProject).toHaveBeenCalledTimes(2);
    expect(hook.result.current.project).toBe(before);
    getProject.mockResolvedValue(project({ name: "Renamed", cameras: [cam("Cam 1", [rec("r1")], "c1")] }));
    await act(async () => void (await hook.result.current.refetch()));
    expect(hook.result.current.project).not.toBe(before);
    expect(hook.result.current.project?.name).toBe("Renamed");
  });

  it("project_changed reads the project, not the job list", async () => {
    await mount();
    await send({ type: "project_changed", project_id: "p1" });
    expect(getProject).toHaveBeenCalledTimes(2);
    expect(projectJobs).toHaveBeenCalledTimes(1);
    await send({ type: "project_changed", project_id: "other" });
    expect(getProject).toHaveBeenCalledTimes(2);
    await send({ type: "reconnected" }); // the socket has no replay: everything is read again
    expect(projectJobs).toHaveBeenCalledTimes(2);
  });

  it("the echo of our own change is skipped when a read started after the change settled", async () => {
    const hook = await mount();
    h.own = { out: 0, settledAt: performance.now() }; // our change just settled...
    await act(async () => void (await hook.result.current.refetch())); // ...and the screen read the project after it
    expect(getProject).toHaveBeenCalledTimes(2);
    await send({ type: "project_changed", project_id: "p1" });
    expect(getProject).toHaveBeenCalledTimes(2);
    // one change, one echo: another event right after is something else (a job saved the project) and is read
    await send({ type: "project_changed", project_id: "p1" });
    expect(getProject).toHaveBeenCalledTimes(3);
  });

  it("an event with our change still out, or with no read since it settled, is read", async () => {
    await mount();
    h.own = { out: 1, settledAt: null };
    await send({ type: "project_changed", project_id: "p1" });
    expect(getProject).toHaveBeenCalledTimes(2);
    h.own = { out: 0, settledAt: performance.now() + 1 }; // settled after the last read started
    await send({ type: "project_changed", project_id: "p1" });
    expect(getProject).toHaveBeenCalledTimes(3);
  });
});

describe("the two contexts (U2)", () => {
  const core = (jobs: Job[]): ProjectCoreValue => ({
    project: p1(), jobs, jobStatuses: jobs, loading: false, notFound: false, offline: false, offlineFolder: null, error: null,
    refetch: async () => null, upsertJob: () => {}, readOnly: false,
  });

  it("a useProjectCore reader isn't rendered by progress; useProjectJobs and useProjectContext readers are", () => {
    const counts = { core: 0, jobs: 0, both: 0 };
    const Core = memo(function Core() {
      useProjectCore();
      counts.core++;
      return null;
    });
    const Live = memo(function Live() {
      const jobs = useProjectJobs();
      counts.jobs++;
      return <span data-testid="pct">{jobs[0]?.progress}</span>;
    });
    const Both = memo(function Both() {
      const { jobs, jobStatuses } = useProjectContext();
      counts.both++;
      const first = useRef(jobStatuses);
      return <span data-testid="both">{`${jobs[0]?.progress} ${first.current === jobStatuses}`}</span>;
    });
    const steady = core([running(0.1)]);
    const tree = (live: Job[]) => (
      <JobsContext.Provider value={live}>
        <ProjectContext.Provider value={steady}>
          <Core />
          <Live />
          <Both />
        </ProjectContext.Provider>
      </JobsContext.Provider>
    );
    const view = render(tree([running(0.1)]));
    expect(counts).toEqual({ core: 1, jobs: 1, both: 1 });
    view.rerender(tree([running(0.5)]));
    view.rerender(tree([running(0.9)]));
    expect(counts).toEqual({ core: 1, jobs: 3, both: 3 });
    expect(view.getByTestId("pct")).toHaveTextContent("0.9");
    expect(view.getByTestId("both")).toHaveTextContent("0.9 true"); // live progress, the same status list
  });
});

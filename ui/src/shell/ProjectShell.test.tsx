import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, Job } from "../api/types";
import { cam, job, project, rec } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      getProject: vi.fn(), projectJobs: vi.fn(), listProjects: vi.fn(), health: vi.fn(), getAnalysis: vi.fn(),
      getPremiere: vi.fn(async () => ({ installed: false, name: null })),
    },
    subscribe: vi.fn(),
  };
});
import { api, subscribe } from "../api/client";
import { EngineProvider } from "../lib/engine";
import { JOB_BATCH_MS, useProjectContext, useProjectCore, useProjectJobs } from "../lib/useProject";
import ProjectShell from "./ProjectShell";

let emit: (e: EngineEvent) => void = () => {};
const counts = { core: 0, live: 0, legacy: 0 };

/** A screen that reads only the project: what the timeline should be. */
function CoreScreen() {
  const { project: p, jobs } = useProjectCore();
  counts.core++;
  return <p data-testid="core">{`${p.name} ${jobs.map((j) => j.status).join(",")}`}</p>;
}
/** The one small piece that draws progress. */
function Progress() {
  const jobs = useProjectJobs();
  counts.live++;
  return <p data-testid="pct">{Math.round((jobs[0]?.progress ?? 0) * 100)}</p>;
}
/** A screen still on the old hook: live jobs, so it follows progress. */
function LegacyScreen() {
  const { jobs } = useProjectContext();
  counts.legacy++;
  return <p data-testid="legacy">{Math.round((jobs[0]?.progress ?? 0) * 100)}</p>;
}

const running = (progress: number, over: Partial<Job> = {}) => job("a", { kind: "proxy", target: "r1", status: "running", progress, ...over });
const tick = (j: Job) => act(async () => void emit({ type: "job", job: j }));

beforeEach(() => {
  vi.resetAllMocks();
  counts.core = counts.live = counts.legacy = 0;
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  vi.mocked(api.getProject).mockImplementation(async () => project({ name: "Set", cameras: [cam("Cam 1", [rec("r1")], "c1")] }));
  vi.mocked(api.projectJobs).mockResolvedValue([running(0.1)]);
  vi.mocked(api.getAnalysis).mockResolvedValue({ status: "pending", job_id: "a1", progress: 0, message: "" });
  vi.mocked(api.getPremiere).mockResolvedValue({ installed: false, name: null } as never);
});
afterEach(() => vi.useRealTimers());

function mount() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/probe"]}>
      <EngineProvider>
        <Routes>
          <Route path="/p/:id" element={<ProjectShell />}>
            <Route
              path="probe"
              element={
                <>
                  <CoreScreen />
                  <Progress />
                  <LegacyScreen />
                </>
              }
            />
          </Route>
        </Routes>
      </EngineProvider>
    </MemoryRouter>,
  );
}

describe("ProjectShell: job progress and the screen (U2)", () => {
  it("progress ticks reach the piece that draws progress and never re-render a screen that reads only the project", async () => {
    mount();
    await screen.findByTestId("core");
    await waitFor(() => expect(screen.getByTestId("pct")).toHaveTextContent("10"));
    await waitFor(() => expect(screen.getByTestId("core")).toHaveTextContent("Set running"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await act(async () => void vi.advanceTimersByTime(JOB_BATCH_MS * 2));
    const before = { ...counts };

    // forty ticks, as an import and an analysis send in a second
    for (let i = 1; i <= 40; i++) {
      await tick(running(0.1 + i * 0.02));
      await act(async () => void vi.advanceTimersByTime(25));
    }
    await act(async () => void vi.advanceTimersByTime(JOB_BATCH_MS));
    expect(screen.getByTestId("pct")).toHaveTextContent("90");
    expect(screen.getByTestId("legacy")).toHaveTextContent("90");
    expect(counts.core).toBe(before.core); // not once
    // batched: about one update per 250 ms over that second, not forty
    expect(counts.live - before.live).toBeGreaterThan(0);
    expect(counts.live - before.live).toBeLessThanOrEqual(6);
    expect(counts.legacy - before.legacy).toBeLessThanOrEqual(6);
  });

  it("a job finishing does reach the project screen, at once", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("core")).toHaveTextContent("Set running"));
    await tick(running(1, { status: "done" }));
    expect(screen.getByTestId("core")).toHaveTextContent("Set done");
  });
});

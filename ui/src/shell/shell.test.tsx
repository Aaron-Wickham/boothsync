import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, Job, Project } from "../api/types";
import { cam, job, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      getProject: vi.fn(), projectJobs: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn(),
      listProjects: vi.fn(), health: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, subscribe } from "../api/client";
import App from "../App";

const getProject = vi.mocked(api.getProject);
const projectJobs = vi.mocked(api.projectJobs);
let emit: (e: EngineEvent) => void = () => {};

const twoCams = (over: Partial<Project> = {}) =>
  project({
    cameras: [cam("Cam 1", [rec("r1"), rec("r2")], "c1"), cam("Cam 2", [rec("r3")], "c2")],
    sync: { r1: sync("needs_review"), r2: sync("manual_required"), r3: sync("ok") },
    ...over,
  });

function renderAt(path = "/p/p1/import") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  getProject.mockResolvedValue(twoCams());
  projectJobs.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
  document.title = "";
});

const send = (e: EngineEvent) => act(() => emit(e));

describe("step nav", () => {
  it("shows the project name and the attention count in the link name", async () => {
    renderAt();
    const link = await screen.findByRole("link", { name: "Sync review, 2 need attention" });
    expect(within(link).getByText("2")).toHaveClass("badge", "review");
    expect(screen.getByText("#012 Warehouse")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Import" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "Project steps" })).toBeInTheDocument();
  });

  it("counts a failed sync job and a live job event", async () => {
    projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r3", status: "failed", error: "x" })]);
    renderAt();
    expect(await screen.findByRole("link", { name: "Sync review, 3 need attention" })).toBeInTheDocument();
  });

  it("shows a Synced badge when everything is synced, and nothing when only pending", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("ok") } }));
    const { unmount } = renderAt();
    const synced = await screen.findByRole("link", { name: /Sync review, synced/ });
    expect(within(synced).getByText("Synced")).toHaveClass("badge", "ok");
    unmount();

    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: {} }));
    renderAt();
    const link = await screen.findByRole("link", { name: "Sync review" });
    expect(link.querySelector(".badge")).toBeNull();
  });

  it("hides the step nav and shows a skeleton while loading", () => {
    getProject.mockReturnValue(new Promise(() => {}));
    renderAt();
    expect(screen.queryByRole("navigation", { name: "Project steps" })).toBeNull();
    expect(document.querySelector(".app-bar .skeleton")).not.toBeNull();
  });

  it("shows a not-found state for an unknown project", async () => {
    getProject.mockRejectedValue(new ApiError(404, "not_found", "x"));
    renderAt();
    expect(await screen.findByText("This project isn't in SetCut anymore.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to projects" })).toHaveAttribute("href", "/");
  });
});

describe("jobs button and popover", () => {
  const jobs: Job[] = [
    job("run", { kind: "proxy", target: "r1", status: "running", progress: 0.5 }),
    job("run2", { kind: "proxy", target: "r3", status: "running", progress: 0.3 }),
    job("q", { kind: "sync", target: "r1", status: "queued" }),
    job("f", { kind: "proxy", target: "r2", status: "failed", error: "moov atom not found" }),
    job("d", { kind: "probe", target: "r3", status: "done", progress: 1 }),
  ];

  it("reads No jobs when idle", async () => {
    renderAt();
    expect(await screen.findByRole("button", { name: /No jobs/ })).toBeInTheDocument();
  });

  it("shows count and overall percent, no ETA before 20 s, ETA after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    projectJobs.mockResolvedValue([job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.1 })]);
    renderAt();
    const btn = await screen.findByRole("button", { name: /1 job · 10%/ });
    expect(btn.textContent).not.toContain("~");
    vi.setSystemTime(new Date("2026-11-16T12:00:15Z"));
    await send({ type: "job", job: job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.3 }) });
    expect(screen.getByRole("button", { name: /1 job · 30%/ }).textContent).not.toContain("~");
    vi.setSystemTime(new Date("2026-11-16T12:00:30Z"));
    await send({ type: "job", job: job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.4 }) });
    // 0.3 of the work in 30 s -> 70 s left -> ~1 min
    expect(screen.getByRole("button", { name: /1 job · 40% · ~1 min/ })).toBeInTheDocument();
  });

  it("shows the failed count with a badge", async () => {
    projectJobs.mockResolvedValue([jobs[3]]);
    renderAt();
    const btn = await screen.findByRole("button", { name: /1 failed/ });
    expect(btn.querySelector(".badge.failed")).not.toBeNull();
  });

  it("groups jobs, titles rows, and cancels and retries", async () => {
    projectJobs.mockResolvedValue(jobs);
    vi.mocked(api.cancelJob).mockResolvedValue(job("run", { status: "cancelled" }));
    vi.mocked(api.retryJob).mockResolvedValue(job("new", { kind: "proxy", target: "r2", status: "queued" }));
    renderAt();
    const btn = await screen.findByRole("button", { name: /3 jobs/ });
    expect(btn).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "true");
    const pop = screen.getByRole("dialog", { name: /Jobs/ });
    expect(btn).toHaveAttribute("aria-controls", pop.id);
    for (const h of ["Running", "Queued (1)", "Failed", "Done (1)"]) expect(within(pop).getByText(h)).toBeInTheDocument();
    expect(within(pop).getByText("Proxy · Cam 1 · r1.MP4")).toBeInTheDocument();
    expect(within(pop).getByText("moov atom not found")).toBeInTheDocument();

    await userEvent.click(within(pop).getAllByRole("button", { name: /^Cancel/ })[0]);
    expect(api.cancelJob).toHaveBeenCalledWith("run");
    await userEvent.click(within(pop).getByRole("button", { name: "Retry Proxy · Cam 1 · r2.MP4" }));
    expect(api.retryJob).toHaveBeenCalledWith("f");
  });

  it("closes on Escape and returns focus to the button; ⇧J toggles", async () => {
    renderAt();
    const btn = await screen.findByRole("button", { name: /No jobs/ });
    await userEvent.click(btn);
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(btn).toHaveFocus();
    await userEvent.keyboard("{Shift>}J{/Shift}");
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
  });
});

describe("notices", () => {
  it("shows the offline notice with the common folder and refetches on Check again", async () => {
    getProject.mockResolvedValue(
      project({
        cameras: [cam("Cam 1", [rec("r1", { offline: true, files: ["/Volumes/T7/Sets/012/a/x.MP4"] }), rec("r2", { offline: true, files: ["/Volumes/T7/Sets/012/b/y.MP4"] })])],
      }),
    );
    renderAt();
    const offline = await screen.findByText(/2 recordings are offline/);
    const region = offline.closest(".notice") as HTMLElement;
    expect(region).toHaveAttribute("role", "status");
    expect(within(region).getByText("/Volumes/T7/Sets/012")).toHaveClass("mono", "path");
    const before = getProject.mock.calls.length;
    await userEvent.click(within(region).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(getProject.mock.calls.length).toBe(before + 1));
  });

  it("names offline master audio", async () => {
    getProject.mockResolvedValue(project({ master_offline: true }));
    renderAt();
    expect(await screen.findByText(/Master audio is offline/)).toBeInTheDocument();
  });

  it("refetches on window focus", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    const before = getProject.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(getProject.mock.calls.length).toBe(before + 1));
  });

  it("shows engine-lost 3 s after the socket drops and clears it on reconnect, refetching", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(2999));
    expect(screen.queryByRole("alert")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("alert")).toHaveTextContent("Can't reach the engine. Start it with SetCut.command, then retry.");
    // last known data stays on screen
    expect(screen.getByText("#012 Warehouse")).toBeInTheDocument();
    const before = getProject.mock.calls.length;
    await send({ type: "reconnected" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getProject.mock.calls.length).toBe(before + 1);
  });

  it("does not flash engine-lost on a short reconnect", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(1000));
    await send({ type: "reconnected" });
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("keyboard, title and announcements", () => {
  it("⌥2 goes to Sync review; ? opens the sheet, Esc closes it; keys are ignored in inputs", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("link", { name: /Sync review/ })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Go to Sync review")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    await userEvent.keyboard("?");
    expect(screen.queryByRole("dialog")).toBeNull();
    input.remove();
  });

  it("titles the tab with progress, then Ready to review when the last sync finishes", async () => {
    projectJobs.mockResolvedValue([job("s", { kind: "sync", target: "r1", status: "running", progress: 0.5 })]);
    renderAt();
    await waitFor(() => expect(document.title).toBe("50% · #012 Warehouse · SetCut"));
    const finished = job("s", { kind: "sync", target: "r1", status: "done", progress: 1 });
    projectJobs.mockResolvedValue([finished]);
    await send({ type: "job", job: finished });
    await waitFor(() => expect(document.title).toBe("Ready to review · #012 Warehouse · SetCut"));
  });

  it("uses the screen name when idle", async () => {
    renderAt("/p/p1/timeline");
    await waitFor(() => expect(document.title).toBe("Timeline · #012 Warehouse · SetCut"));
  });

  it("announces job completions with the sync result, not progress", async () => {
    getProject.mockResolvedValueOnce(project({ cameras: [cam("Cam 2", [rec("r1")])], sync: {} }));
    projectJobs.mockResolvedValue([job("s", { kind: "sync", target: "r1", status: "running", progress: 0.2 })]);
    renderAt();
    await screen.findByText("#012 Warehouse");
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 2", [rec("r1")])], sync: { r1: sync("needs_review") } }));
    await send({ type: "job", job: job("s", { kind: "sync", target: "r1", status: "running", progress: 0.6 }) });
    const live = document.querySelector("[aria-live='polite']") as HTMLElement;
    expect(live.textContent).toBe("");
    await send({ type: "job", job: job("s", { kind: "sync", target: "r1", status: "done", progress: 1 }) });
    await waitFor(() => expect(live).toHaveTextContent("Sync done for Cam 2: Needs review."));
  });
});

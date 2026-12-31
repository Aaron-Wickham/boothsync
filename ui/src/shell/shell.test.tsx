import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, Job, LocateAnswer, LocateLeft, Project, ProjectSummary } from "../api/types";
import { cam, job, project, rec, sync, seeStepTours } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      // the Sync route renders the real screen
      proxyUrl: actual.api.proxyUrl, masterUrl: actual.api.masterUrl, audioUrl: actual.api.audioUrl, waveform: vi.fn(), getEnvelope: vi.fn(),
      getProject: vi.fn(), projectJobs: vi.fn(), cancelJob: vi.fn(), retryJob: vi.fn(), getAnalysis: vi.fn(),
      listProjects: vi.fn(), health: vi.fn(), createProject: vi.fn(), pick: vi.fn(), locate: vi.fn(), renameProject: vi.fn(),
      getPremiere: vi.fn(async () => ({ installed: false, name: null })), exportPremiere: vi.fn(),
      soundcloudStatus: async () => ({ connected: false, key_help: "" }),
    },
    // the cards' own reads: nothing to say here (their tests are their own)
    colourApi: { ...actual.colourApi, get: async () => null },
    music: { ...actual.music, settings: async () => null, tracks: async () => null },
    subscribe: vi.fn(),
    removeProject: vi.fn(),
  };
});

import { api, removeProject, subscribe } from "../api/client";
import App from "../App";
import { Tour } from "../ui/Tour";
import AppFrame from "./AppFrame";
import { quiet } from "../test/quiet";
import { useHelpTour } from "../lib/help";

const getProject = vi.mocked(api.getProject);
const projectJobs = vi.mocked(api.projectJobs);
let emit: (e: EngineEvent) => void = () => {};

const twoCams = (over: Partial<Project> = {}) =>
  project({
    cameras: [cam("Cam 1", [rec("r1"), rec("r2")], "c1"), cam("Cam 2", [rec("r3")], "c2")],
    sync: { r1: sync("needs_review"), r2: sync("manual_required"), r3: sync("ok") },
    ...over,
  });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
const where = () => screen.getByTestId("where").textContent;

function renderAt(path = "/p/p1/import") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // the Import tour opens on a first visit; these tests are about the frame around it
  localStorage.setItem("boothsync:tour:import", "1");
  localStorage.setItem("boothsync:tour:sync", "1");
  seeStepTours(); // the Cuts, Motion and Clips tours too (TimelineScreen.test)
  vi.resetAllMocks();
  vi.mocked(api.waveform).mockResolvedValue({ peaks: [] });
  vi.mocked(api.getEnvelope).mockResolvedValue({ values: [], peak_abs: 0, full_peak_abs: 0 });
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  getProject.mockResolvedValue(twoCams());
  projectJobs.mockResolvedValue([]);
  vi.mocked(api.getAnalysis).mockResolvedValue({ status: "pending", job_id: "a1", progress: 0, message: "" });
});

afterEach(() => {
  vi.useRealTimers();
  document.title = "";
});

const send = (e: EngineEvent) => act(() => emit(e));

describe("an editors' file that waits for its graded clips", () => {
  const KEY = "boothsync:editor-wait:p1";
  const wait = () => localStorage.setItem(KEY, JSON.stringify({ to: "premiere", exists: "ask", job: "g1", name: "Warehouse" }));
  const clips = (status: Job["status"]) => job("g1", { kind: "render", target: "graded", status });
  afterEach(() => localStorage.removeItem(KEY));

  it("is still waited for after a reload, and is written on whatever screen is open", async () => {
    wait();
    projectJobs.mockResolvedValue([clips("running")]);
    vi.mocked(api.exportPremiere).mockResolvedValue({ path: "/x/Warehouse.xml", warnings: [] } as never);
    vi.mocked(api.listProjects).mockResolvedValue([]);
    renderAt("/");
    await waitFor(() => expect(projectJobs).toHaveBeenCalledWith("p1"));
    expect(api.exportPremiere).not.toHaveBeenCalled();
    send({ type: "job", job: clips("done") });
    expect(await screen.findByText("Exported: Warehouse.xml")).toBeInTheDocument();
    expect(api.exportPremiere).toHaveBeenCalledTimes(1);
  });

  it("clips that finished while nobody listened are found, and ones the engine lost are said", async () => {
    wait();
    projectJobs.mockResolvedValue([clips("done")]);
    vi.mocked(api.exportPremiere).mockResolvedValue({ path: "/x/Warehouse.xml", warnings: [] } as never);
    renderAt();
    expect(await screen.findByText("Exported: Warehouse.xml")).toBeInTheDocument();
    cleanup();
    vi.mocked(api.exportPremiere).mockClear();
    wait();
    projectJobs.mockResolvedValue([]);
    renderAt();
    expect(await screen.findByText("Didn't export Warehouse: its graded clips weren't finished.")).toBeInTheDocument();
    expect(api.exportPremiere).not.toHaveBeenCalled();
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("opening a project with no step in the address (File › Open, a project folder)", () => {
  it("goes to its next step, as from its card on Home; Import when that can't be read", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([{ id: "p1", name: "x", home: { stage: { step: "sync" } } } as unknown as ProjectSummary]);
    renderAt("/p/p1");
    await waitFor(() => expect(where()).toBe("/p/p1/sync"));
    cleanup();
    vi.mocked(api.listProjects).mockRejectedValue(new ApiError(0, "network", ""));
    renderAt("/p/p1");
    await waitFor(() => expect(where()).toBe("/p/p1/import"));
  });
});

describe("step nav", () => {
  it("shows the project name and the attention count in the link name", async () => {
    renderAt();
    const link = await screen.findByRole("link", { name: "Sync, 2 need attention" });
    expect(within(link).getByText("2")).toHaveClass("badge", "review");
    expect(screen.getByText("#012 Warehouse")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Import, done" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("navigation", { name: "Project steps" })).toBeInTheDocument();
  });

  it("has eight steps in order, linking to Import, Sync and the Timeline steps", async () => {
    renderAt();
    const nav = await screen.findByRole("navigation", { name: "Project steps" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent?.replace(/[✓\d]/g, ""))).toEqual(["Import", "Sync", "Drops", "Cuts", "Motion", "Color", "Clips", "Export"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/p/p1/import",
      "/p/p1/sync",
      "/p/p1/drops",
      "/p/p1/cuts",
      "/p/p1/motion",
      "/p/p1/colour",
      "/p/p1/clips",
      "/p/p1/export",
    ]);
  });

  it("clicking Clips opens the Clips step and marks Clips current", async () => {
    renderAt();
    fireEvent.click(await screen.findByRole("link", { name: "Clips" }));
    expect(where()).toBe("/p/p1/clips");
    expect(screen.getByRole("link", { name: "Clips" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("region", { name: "Clips" })).toBeInTheDocument();
    await quiet();
  });

  it("⌥3–8 go to Drops, Cuts, Motion, Color, Clips and Export", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("{Alt>}4{/Alt}");
    expect(where()).toBe("/p/p1/cuts");
    expect(screen.getByRole("link", { name: "Cuts" })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Alt>}3{/Alt}");
    expect(where()).toBe("/p/p1/drops");
    await userEvent.keyboard("{Alt>}5{/Alt}");
    expect(where()).toBe("/p/p1/motion");
    expect(screen.getByRole("link", { name: "Motion" })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Alt>}6{/Alt}");
    expect(where()).toBe("/p/p1/colour");
    await userEvent.keyboard("{Alt>}7{/Alt}");
    expect(where()).toBe("/p/p1/clips");
    await userEvent.keyboard("{Alt>}8{/Alt}");
    expect(where()).toBe("/p/p1/export");
    expect(screen.getByRole("link", { name: "Export" })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Alt>}1{/Alt}");
    expect(where()).toBe("/p/p1/import");
  });

  it("counts a failed sync job and a live job event", async () => {
    projectJobs.mockResolvedValue([job("j1", { kind: "sync", target: "r3", status: "failed", error: "x" })]);
    renderAt();
    expect(await screen.findByRole("link", { name: "Sync, 3 need attention" })).toBeInTheDocument();
  });

  it("marks Sync done with a check when everything is synced, and nothing when only pending", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("ok") } }));
    const { unmount } = renderAt();
    const synced = await screen.findByRole("link", { name: "Sync, done" });
    expect(synced.querySelector(".trail-check")).not.toBeNull();
    expect(synced.querySelector(".badge")).toBeNull();
    unmount();

    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: {} }));
    renderAt();
    const link = await screen.findByRole("link", { name: "Sync" });
    expect(link.querySelector(".badge")).toBeNull();
    expect(link.querySelector(".trail-check")).toBeNull();
  });

  it("hides the step nav and shows a skeleton while loading", async () => {
    getProject.mockReturnValue(new Promise(() => {}));
    renderAt();
    expect(screen.queryByRole("navigation", { name: "Project steps" })).toBeNull();
    expect(document.querySelector(".app-bar .skeleton")).not.toBeNull();
    await quiet();
  });

  it("a project load error offers Try again and Back to projects", async () => {
    getProject.mockRejectedValueOnce(new ApiError(500, "boom", "x"));
    renderAt();
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("link", { name: "Back to projects" })).toHaveAttribute("href", "/");
    await userEvent.click(again);
    expect(await screen.findByRole("navigation", { name: "Project steps" })).toBeInTheDocument();
  });

  it("an unknown route says there's nothing there, with a way back", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([]);
    renderAt("/nowhere");
    expect(screen.getByRole("heading", { name: "There's nothing at this address" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to projects" })).toHaveAttribute("href", "/");
  });

  it("an old /timeline link lands on Drops, and ?step= on that step", async () => {
    const { unmount } = renderAt("/p/p1/timeline");
    await waitFor(() => expect(where()).toBe("/p/p1/drops"));
    expect(await screen.findByRole("link", { name: "Drops" })).toHaveAttribute("aria-current", "page");
    unmount();
    renderAt("/p/p1/timeline?step=clips");
    await waitFor(() => expect(where()).toBe("/p/p1/clips"));
    expect(await screen.findByRole("link", { name: "Clips" })).toHaveAttribute("aria-current", "page");
  });

  it("an old ?step= naming no step lands on Drops", async () => {
    renderAt("/p/p1/timeline?step=bogus");
    await waitFor(() => expect(where()).toBe("/p/p1/drops"));
  });

  it("each Timeline step shows the Timeline skeleton while the project loads", () => {
    getProject.mockReturnValue(new Promise(() => {}));
    for (const step of ["drops", "cuts", "motion", "clips"]) {
      const { unmount } = renderAt(`/p/p1/${step}`);
      expect(document.querySelector("main .tl-skeleton")).not.toBeNull();
      unmount();
    }
    const { unmount } = renderAt("/p/p1/sync");
    expect(document.querySelector("main .tl-skeleton")).toBeNull();
    unmount();
  });

  it("loading shows no stray title skeleton in the workspace", async () => {
    getProject.mockReturnValue(new Promise(() => {}));
    renderAt();
    expect(document.querySelector("main .name-skel")).toBeNull();
    await quiet();
  });

  it("shows a not-found state for an unknown project", async () => {
    getProject.mockRejectedValue(new ApiError(404, "not_found", "x"));
    renderAt();
    expect(await screen.findByText("This project isn't in BoothSync anymore")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to projects" })).toHaveAttribute("href", "/");
    expect(document.querySelector(".name-skel")).toBeNull(); // nothing is still loading
  });
});

describe("project menu", () => {
  const summary = (id: string, name: string, created_at: string, offline = false) =>
    ({ id, name, folder: `/Sets/${id}`, created_at, camera_count: 2, offline, sync_summary: null }) as ProjectSummary;

  beforeEach(() => {
    vi.mocked(api.listProjects).mockResolvedValue([
      summary("p1", "#012 Warehouse", "2026-11-10T12:00:00"),
      summary("p2", "#013 Boiler", "2026-11-12T12:00:00"),
      summary("p3", "#011 Old", "2026-11-01T12:00:00", true),
    ]);
  });

  const projectButton = () => screen.findByRole("button", { name: "#012 Warehouse, project" });
  const card = () => screen.getByRole("dialog", { name: "Project" });

  it("shows the mark (home) and the project name as a button that opens a card, no slash", async () => {
    renderAt();
    const btn = await projectButton();
    expect(btn).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.getByRole("link", { name: "BoothSync, all projects" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("banner")).not.toHaveTextContent("/");
  });

  it("the card: this project with Rename, then recent others newest first (an offline one off), All projects and New project; no checked list", async () => {
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    const c = within(card());
    expect(c.getByText("#012 Warehouse")).toBeInTheDocument();
    expect(c.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    await waitFor(() => expect(c.getAllByRole("listitem")).toHaveLength(2));
    const rows = c.getAllByRole("listitem").map((li) => li.querySelector(".pm-row-name")?.textContent);
    expect(rows).toEqual(["#013 Boiler", "#011 Old"]);
    expect(c.getByRole("button", { name: /#011 Old/ })).toBeDisabled();
    expect(c.getByRole("button", { name: "All projects" })).toBeInTheDocument();
    expect(c.getByRole("button", { name: "New project" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens another project, and All projects goes home", async () => {
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    await user.click(await within(card()).findByRole("button", { name: /#013 Boiler/ }));
    expect(where()).toBe("/p/p2/import");
    await user.click(await projectButton());
    await user.click(within(card()).getByRole("button", { name: "All projects" }));
    expect(where()).toBe("/");
  });

  it("opens the other project at the step it is on, as its card on the home screen does", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([{ ...summary("p2", "#013 Boiler", "2026-11-12T12:00:00"), home: { stage: { step: "cuts" } } } as unknown as ProjectSummary]);
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    await user.click(await within(card()).findByRole("button", { name: /#013 Boiler/ }));
    expect(where()).toBe("/p/p2/cuts");
  });

  it("Rename edits the name in place: Enter saves through the engine, Esc cancels", async () => {
    vi.mocked(api.renameProject).mockResolvedValue(twoCams({ name: "#012 Warehouse (live)" }));
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    await user.click(within(card()).getByRole("button", { name: "Rename" }));
    const field = within(card()).getByRole("textbox", { name: "Project name" }) as HTMLInputElement;
    expect(field).toHaveAttribute("maxlength", "120");
    // the old name starts selected, so typing replaces it
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
    await user.clear(field);
    await user.type(field, "#012 Warehouse (live){Enter}");
    await waitFor(() => expect(api.renameProject).toHaveBeenCalledWith("p1", "#012 Warehouse (live)"));
    expect(await screen.findByRole("button", { name: "#012 Warehouse (live), project" })).toBeInTheDocument();
    vi.mocked(api.renameProject).mockClear();
    await user.click(within(card()).getByRole("button", { name: "Rename" }));
    await user.type(within(card()).getByRole("textbox", { name: "Project name" }), "x{Escape}");
    expect(within(card()).queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(api.renameProject).not.toHaveBeenCalled();
  });

  it("a rename that fails is sent once, and the field keeps the focus", async () => {
    let fail!: (e: Error) => void;
    vi.mocked(api.renameProject).mockReset().mockReturnValue(new Promise((_, no) => (fail = no)));
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    await user.click(within(card()).getByRole("button", { name: "Rename" }));
    const field = within(card()).getByRole("textbox", { name: "Project name" });
    await user.clear(field);
    await user.type(field, "New{Enter}");
    expect(field).toBeEnabled(); // turned off, it would lose the focus, and that saves again
    fireEvent.blur(field);
    await act(async () => fail(new Error("down")));
    expect(await within(card()).findByRole("alert")).toBeInTheDocument();
    expect(vi.mocked(api.renameProject).mock.calls).toEqual([["p1", "New"]]);
    expect(within(card()).getByRole("textbox", { name: "Project name" })).toHaveFocus();
  });

  it("＋ New project opens the new project dialog on the projects home", async () => {
    vi.mocked(api.health).mockResolvedValue({ default_project_dir: "/Users/dj/.boothsync/projects" } as unknown as Awaited<ReturnType<typeof api.health>>);
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    await user.click(within(card()).getByRole("button", { name: "New project" }));
    expect(await screen.findByRole("dialog", { name: "New project" })).toBeInTheDocument();
    expect(where()).toBe("/");
  });

  it("Remove from BoothSync… asks first (the folder and footage stay), then forgets it and goes home", async () => {
    vi.mocked(removeProject).mockResolvedValue({ ok: true, folder: "/Sets/p1" });
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    const btn = within(card()).getByRole("button", { name: "Remove from BoothSync…" });
    expect(btn).toHaveClass("danger");
    await user.click(btn);
    expect(screen.queryByRole("dialog", { name: "Project" })).toBeNull(); // the confirm takes over from the card
    const confirm = screen.getByRole("dialog", { name: "Remove #012 Warehouse from BoothSync?" });
    expect(confirm).toHaveTextContent("Its folder and footage stay where they are.");
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(removeProject).not.toHaveBeenCalled();
    expect(where()).toBe("/p/p1/import");
    await user.click(await projectButton());
    await user.click(within(card()).getByRole("button", { name: "Remove from BoothSync…" }));
    vi.mocked(api.listProjects).mockResolvedValue([summary("p2", "#013 Boiler", "2026-11-12T12:00:00")]);
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(removeProject).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(where()).toBe("/"));
  });

  it("says so when the list can't load", async () => {
    vi.mocked(api.listProjects).mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    renderAt();
    await user.click(await projectButton());
    expect(await within(card()).findByText("Couldn't load your projects.")).toBeInTheDocument();
  });
});

describe("the project menu's list", () => {
  it("an older list that answers last isn't shown", async () => {
    let late!: (l: ProjectSummary[]) => void;
    renderAt();
    const button = await screen.findByRole("button", { name: /#012 Warehouse/ });
    vi.mocked(api.listProjects).mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValue([{ id: "p3", name: "Kept", folder: "/s/3", created_at: "2026-11-12T12:00:00" }] as ProjectSummary[]);
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText("Kept")).toBeInTheDocument();
    await act(async () => late([{ id: "p2", name: "Removed", folder: "/s/2", created_at: "2026-11-12T12:00:00" }] as ProjectSummary[]));
    expect(screen.queryByText("Removed")).toBeNull();
  });
});

describe("offline project folder", () => {
  const offline = () => new ApiError(404, "project_offline", "");
  const listed = [{ id: "p1", name: "#012 Warehouse", folder: "/Volumes/T7/Sets/012" }] as ProjectSummary[];

  it("says the folder is offline, names it, and checks again", async () => {
    getProject.mockRejectedValue(offline());
    vi.mocked(api.listProjects).mockResolvedValue(listed);
    renderAt();
    expect(await screen.findByRole("heading", { name: "Project folder is offline" })).toBeInTheDocument();
    const help = await screen.findByText(/Connect the drive with/);
    expect(help).toHaveTextContent("Connect the drive with /Volumes/T7/Sets/012, then Check again.");
    expect(within(help).getByText("/Volumes/T7/Sets/012")).toHaveClass("path");
    expect(screen.queryByText("This project isn't in BoothSync anymore")).toBeNull();
    getProject.mockResolvedValue(twoCams());
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("navigation", { name: "Project steps" })).toBeInTheDocument();
  });

  it("works without the folder when the projects list can't say", async () => {
    getProject.mockRejectedValue(offline());
    vi.mocked(api.listProjects).mockRejectedValue(new ApiError(0, "network", ""));
    renderAt();
    expect(await screen.findByText("Connect the project's drive, then Check again.")).toBeInTheDocument();
  });

  it("an unplugged drive after loading reads as offline, not deleted", async () => {
    vi.mocked(api.listProjects).mockResolvedValue(listed);
    renderAt();
    await screen.findByRole("navigation", { name: "Project steps" });
    getProject.mockRejectedValue(offline());
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(await screen.findByRole("heading", { name: "Project folder is offline" })).toBeInTheDocument();
    expect(screen.queryByText("This project isn't in BoothSync anymore")).toBeNull();
  });

  it("the screen is put away while the drive is gone, and is the same one when it is back", async () => {
    vi.mocked(api.listProjects).mockResolvedValue(listed);
    renderAt();
    const card = await screen.findByRole("heading", { name: /Cam 1/ });
    getProject.mockRejectedValue(offline());
    await act(async () => window.dispatchEvent(new Event("focus")));
    await screen.findByRole("heading", { name: "Project folder is offline" });
    expect(card).not.toBeVisible();
    expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
    getProject.mockResolvedValue(twoCams());
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Project folder is offline" })).toBeNull());
    expect(card).toBeVisible(); // kept, with its undo history, not made again
  });
});

describe("jobs button and popover", () => {
  const jobs: Job[] = [
    job("run", { kind: "proxy", target: "r1", status: "running", progress: 0.5 }),
    job("run2", { kind: "proxy", target: "r3", status: "running", progress: 0.3 }),
    job("q", { kind: "sync", target: "r1", status: "queued" }),
    job("f", { kind: "proxy", target: "r2", status: "failed", error: "moov atom not found", error_code: "cut_short", retryable: true }),
    job("d", { kind: "probe", target: "r3", status: "done", progress: 1 }),
  ];

  it("reads No jobs when idle", async () => {
    renderAt();
    expect(await screen.findByRole("button", { name: /No jobs/ })).toBeInTheDocument();
  });

  it("with no jobs the popover says only Nothing running", async () => {
    renderAt("/p/p1/sync");
    await userEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    const pop = screen.getByRole("dialog", { name: /Jobs/ });
    expect(within(pop).getByText("Nothing running")).toBeInTheDocument();
    expect(within(pop).queryByRole("link")).toBeNull();
  });

  it("jobs of a removed recording leave the popover saying Nothing running", async () => {
    projectJobs.mockResolvedValue([job("old", { kind: "proxy", target: "removed-rec", status: "failed", error: "boom" })]);
    renderAt("/p/p1/import");
    await userEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    const pop = screen.getByRole("dialog", { name: /Jobs/ });
    expect(within(pop).getByText("Nothing running")).toBeInTheDocument();
  });

  it("shows count and overall percent, and keeps the time left for the list", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    projectJobs.mockResolvedValue([job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.1 })]);
    renderAt();
    const btn = await screen.findByRole("button", { name: /1 job · 10%/ });
    expect(btn.textContent).not.toContain("~");
    // the time-left sample is taken in a passive effect, which React may run after the button is drawn:
    // let it run at 12:00:00 before the clock moves, or a slow runner takes the 10% sample at 12:00:15
    await act(async () => {});
    vi.setSystemTime(new Date("2026-11-16T12:00:15Z"));
    await send({ type: "job", job: job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.3 }) });
    expect(screen.getByRole("button", { name: /1 job · 30%/ }).textContent).not.toContain("~");
    vi.setSystemTime(new Date("2026-11-16T12:00:30Z"));
    await send({ type: "job", job: job("a", { kind: "proxy", target: "r1", status: "running", progress: 0.4 }) });
    // 0.3 of the work in 30 s -> 70 s left -> ~1 min
    const withEta = screen.getByRole("button", { name: /1 job · 40%/ });
    // two facts in the bar; the time left is on the job's own row
    expect(withEta.textContent).not.toContain("min");
    await userEvent.click(withEta);
    expect(screen.getByRole("dialog", { name: /Jobs/ }).querySelector(".job-eta")).toHaveTextContent("1 min");
  });

  it("shows the failed count with a badge", async () => {
    projectJobs.mockResolvedValue([jobs[3]]);
    renderAt();
    const btn = await screen.findByRole("button", { name: /1 failed/ });
    expect(btn.querySelector(".badge.failed")).not.toBeNull();
  });

  it("Skip to content is the first Tab stop and moves focus to the screen's main region", async () => {
    renderAt();
    const skip = await screen.findByRole("link", { name: "Skip to content" });
    await userEvent.tab();
    expect(skip).toHaveFocus();
    await userEvent.click(skip);
    expect(document.activeElement?.tagName).toBe("MAIN");
  });

  it("Dismiss clears a failed job from the list and the top bar's failed chip", async () => {
    const { resetDismissedJobs } = await import("../lib/jobs");
    resetDismissedJobs();
    projectJobs.mockResolvedValue([jobs[3]]);
    renderAt();
    await userEvent.click(await screen.findByRole("button", { name: /1 failed/ }));
    await userEvent.click(await screen.findByRole("button", { name: /^Dismiss / }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /1 failed/ })).toBeNull());
    act(() => resetDismissedJobs());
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
    // one row each: "Cam 1 · preview", the full title (with the file) on hover
    const runRow = within(pop).getByRole("progressbar", { name: "Preview · Cam 1 · r1" }).closest("li")!;
    expect(within(runRow as HTMLElement).getByText("Cam 1 · preview")).toHaveAttribute("title", "Preview · Cam 1 · r1");
    expect(within(pop).getByText("waiting")).toBeInTheDocument();
    // why, in plain words; the engine's own under Details, with Copy
    expect(within(pop).getByText(/^The file looks cut short/)).toBeVisible();
    const details = within(pop).getByText("Details").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(details).toHaveTextContent("moov atom not found");
    expect(within(details).getByText("Copy")).toBeInTheDocument();

    await userEvent.click(within(pop).getAllByRole("button", { name: /^Cancel/ })[0]);
    expect(api.cancelJob).toHaveBeenCalledWith("run");
    expect(within(pop).getByRole("button", { name: "Try again Preview · Cam 1 · r2" })).toHaveTextContent("Try again");
    await userEvent.click(within(pop).getByRole("button", { name: "Try again Preview · Cam 1 · r2" }));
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

describe("jobs popover dismissal", () => {
  it("jobs popover closes on an outside click", async () => {
    renderAt();
    const btn = await screen.findByRole("button", { name: /No jobs/ });
    await userEvent.click(btn);
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("heading", { level: 1 }));
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    // the button itself still toggles
    await userEvent.click(btn);
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    await userEvent.click(btn);
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
  });

  it("jobs popover closes when the route changes", async () => {
    renderAt();
    const btn = await screen.findByRole("button", { name: /No jobs/ });
    await userEvent.click(btn);
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    // a click with no mousedown: only the route change can close it
    fireEvent.click(screen.getByRole("link", { name: /^Sync/ }));
    expect(screen.getByRole("link", { name: /^Sync/ })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
  });

  it("with only the jobs popover open, ⌥2 navigates and closes it", async () => {
    renderAt();
    await userEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("link", { name: /^Sync/ })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
  });

  it("with a menu open, ⌥2 does not navigate", async () => {
    renderAt();
    await userEvent.click(await screen.findByRole("button", { name: "Actions for Cam 1" }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("link", { name: "Import, done" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});

describe("tour as the top layer", () => {
  it("tour open: ⇧J, ? and ⌥2 do nothing; Esc closes only the tour", async () => {
    const onClose = vi.fn();
    render(
      <MemoryRouter initialEntries={["/p/p1/import"]}>
        <App />
        <span id="tour-target">target</span>
        <Tour id="t" steps={[{ target: "#tour-target", title: "Hello tour", body: "Body" }]} open onClose={onClose} />
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: /No jobs/ });
    expect(screen.getByText("Hello tour")).toBeInTheDocument();
    await userEvent.keyboard("J");
    await userEvent.keyboard("?");
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    expect(screen.getByRole("link", { name: "Import, done" })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Import, done" })).toHaveAttribute("aria-current", "page");
  });
});

describe("help menu", () => {
  it("Help is a round button whose menu lists the screen's tour first, then Keyboard shortcuts, which opens the grouped sheet", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    expect(screen.queryByRole("button", { name: "Keyboard shortcuts" })).toBeNull();
    // Import has a tour, so Help is a menu here (with only the shortcut sheet to offer it opens the sheet directly)
    const help = screen.getByRole("button", { name: "Help" });
    expect(help.querySelector("svg")).not.toBeNull();
    await waitFor(() => expect(help).toHaveAttribute("title", "Help (?)"));
    await userEvent.click(help);
    const menu = screen.getByRole("menu", { name: "Help" });
    // Import offers its own tour; screens without one list only the shortcuts
    expect(within(menu).getAllByRole("menuitem").map((i) => i.dataset.label)).toEqual(["Show the Import tour", "Keyboard shortcuts"]);
    await userEvent.click(within(menu).getByRole("menuitem", { name: /^Keyboard shortcuts/ }));
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["This screen", "Everywhere"]);
    expect(within(sheet).getByText("Go to Clips")).toBeInTheDocument();
    expect(within(sheet).getByText("Go to Export")).toBeInTheDocument();
    const rows = within(sheet).getAllByRole("row").map((r) => r.textContent);
    expect(rows).toContain("⌥7Go to Clips");
    expect(rows).toContain("⌥8Go to Export");
    expect(within(sheet).getByText("⇧J")).toBeInTheDocument();
  });

  it("lists a tour a screen registered, and starts it", async () => {
    const start = vi.fn();
    function Screen() {
      useHelpTour("Show the Import tour", start);
      return <h1>Screen</h1>;
    }
    const { rerender } = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppFrame>
          <Screen />
        </AppFrame>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Import tour" }));
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
    // the screen goes away: so does its tour
    rerender(
      <MemoryRouter initialEntries={["/"]}>
        <AppFrame>
          <h1>Other</h1>
        </AppFrame>
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(screen.queryByRole("menuitem", { name: "Show the Import tour" })).toBeNull();
  });

  /** One group of the sheet, by its heading. */
  const group = (sheet: HTMLElement, title: string) => within(within(sheet).getByRole("heading", { level: 3, name: title }).closest("section") as HTMLElement);

  it("on a Timeline step the sheet shows this step's keys and the timeline's; the other steps and Everywhere fold behind one row", async () => {
    renderAt("/p/p1/cuts");
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Cuts", "Timeline"]);
    expect(group(sheet, "Cuts").getByText("Re-cut the selected cut, range or section")).toBeInTheDocument();
    const timeline = group(sheet, "Timeline");
    for (const t of ["Play or pause", "Zoom to fit", "Undo or redo (one history for everything)", "Go to Clips, or back to the step you were on"])
      expect(timeline.getByText(t)).toBeInTheDocument();
    // a shortened line keeps its full wording as the tooltip
    expect(timeline.getByText("Undo or redo (one history for everything)")).toHaveAttribute("title", "Undo or redo the last change, song map, edit or clips (one history)");
    const more = within(sheet).getByRole("button", { name: /Other steps · Everywhere/ });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(more);
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Cuts", "Timeline", "Drops", "Motion", "Color", "Clips", "Everywhere"]);
    expect(group(sheet, "Motion").getByText("Effects in preview on or off")).toBeInTheDocument();
    // only keys the Motion step handles: no camera keys, no edge moves
    const motionKeys = group(sheet, "Motion").getAllByRole("row").map((r) => r.textContent);
    expect(motionKeys.some((t) => t?.includes("Go to the previous or next cut's Motion"))).toBe(true);
    expect(motionKeys.some((t) => t?.includes("camera"))).toBe(false);
    expect(motionKeys.some((t) => t?.includes("⌥"))).toBe(false);
    expect(group(sheet, "Clips").getByText("Rename the clip")).toBeInTheDocument();
    expect(group(sheet, "Everywhere").getByText("Go to Clips")).toBeInTheDocument();
  });

  it("on Drops the sheet lists the Drops answers first", async () => {
    renderAt("/p/p1/drops");
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getAllByRole("heading", { level: 3 })[0]).toHaveTextContent("Drops");
    const drops = group(sheet, "Drops");
    const rows = drops.getAllByRole("row").map((r) => r.textContent);
    expect(rows.slice(0, 3)).toEqual(["YYes: it's right, or make it a drop", "NNot a drop", "DAdd a drop at the playhead"]);
    expect(drops.getByText("Previous or next possible drop")).toBeInTheDocument();
    expect(drops.queryByText("Play or pause")).toBeNull();
  });

  it("on Home the sheet lists no project keys", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([]);
    renderAt("/");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(sheet.textContent).not.toMatch(/⌥|⇧J/);
    expect(within(sheet).getByText("Show this sheet")).toBeInTheDocument();
    expect(within(sheet).getByText("New project")).toBeInTheDocument();
  });

  it("a screen with no keys of its own shows only Everywhere", async () => {
    vi.mocked(api.listProjects).mockResolvedValue([]);
    renderAt("/nowhere");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Everywhere"]);
  });
});

describe("⌘A", () => {
  it("never selects the app's own labels, only what is in a text field", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    expect(fireEvent.keyDown(document.body, { code: "KeyA", key: "a", metaKey: true })).toBe(false);
    const field = document.body.appendChild(document.createElement("input"));
    expect(fireEvent.keyDown(field, { code: "KeyA", key: "a", metaKey: true })).toBe(true);
    field.remove();
  });
});

describe("shortcut sheet", () => {
  it("keeps Close visible", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    // the table scrolls in the body; Close sits outside it, so it stays on screen
    expect(sheet.querySelector("table.shortcuts")?.closest(".dialog-body")).not.toBeNull();
    expect(within(sheet).getByRole("button", { name: "Close" }).closest(".dialog-body")).toBeNull();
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
    expect(within(region).getByText("/Volumes/T7/Sets/012")).toHaveClass("path");
    const before = getProject.mock.calls.length;
    await userEvent.click(within(region).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(getProject.mock.calls.length).toBe(before + 1));
  });

  it("opened while the engine is gone: said once, by the bar, and read when it is back", async () => {
    getProject.mockRejectedValue(new ApiError(0, "network", ""));
    renderAt();
    await screen.findByRole("alert");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    getProject.mockResolvedValue(twoCams());
    await send({ type: "reconnected" });
    vi.useRealTimers();
    expect(await screen.findByRole("navigation", { name: "Project steps" })).toBeInTheDocument();
  });

  it("hides the offline notice while the engine is lost", async () => {
    getProject.mockResolvedValue(project({ master_offline: true, master_drive_away: true }));
    renderAt();
    await screen.findByText(/The music is offline/);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/The music is offline/)).toBeNull();
    await send({ type: "reconnected" });
    vi.useRealTimers();
    expect(await screen.findByText(/The music is offline/)).toBeInTheDocument();
  });

  it("names offline master audio", async () => {
    getProject.mockResolvedValue(project({ master_offline: true, master_drive_away: true }));
    renderAt();
    expect(await screen.findByText(/The music is offline/)).toBeInTheDocument();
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
    expect(screen.getByRole("alert")).toHaveTextContent("BoothSync isn't responding. Quit and reopen it, then try again.");
    // last known data stays on screen
    expect(screen.getByText("#012 Warehouse")).toBeInTheDocument();
    const before = getProject.mock.calls.length;
    await send({ type: "reconnected" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getProject.mock.calls.length).toBe(before + 1);
  });

  it("does not show engine-lost on a short reconnect", async () => {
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

describe("Locate, from the bar", () => {
  const gone = (id: string, file: string, over = {}) => rec(id, { offline: true, files: [file], missing: [file], ...over });
  const two = () => project({ cameras: [cam("Cam 1", [gone("r1", "/Volumes/T7/a/A.MP4"), gone("r2", "/Volumes/T7/a/B.MP4")])] });
  const bar = async (words: RegExp) => within((await screen.findByText(words)).closest(".notice") as HTMLElement);
  const press = (b: ReturnType<typeof within>) => userEvent.click(b.getByRole("button", { name: "Locate the missing files" }));
  const found = (rec_id: string, file: string) => ({ rec_id, was: `/Volumes/T7/a/${file}`, now: `/Volumes/T7/b/${file}` });
  const left = (over: Partial<LocateLeft>): LocateLeft => ({ rec_id: "r1", file: "A.MP4", why: "not_there", ...over });
  const answers = (a: Pick<LocateAnswer, "found" | "left">, after: Project) => vi.mocked(api.locate).mockImplementation(async () => {
    getProject.mockResolvedValue(after);
    return { project: after, ...a };
  });

  it("files gone from a drive that is there were moved or deleted: no folder to connect", async () => {
    getProject.mockResolvedValue(two());
    renderAt();
    const b = await bar(/2 recordings were moved or deleted/);
    expect(b.queryByText("/Volumes/T7/a")).toBeNull();
  });

  it("some gone, some on a drive that is away: offline, and no one folder is named", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [gone("r1", "/Volumes/T7/a/A.MP4"), gone("r2", "/Volumes/T8/B.MP4", { drive_away: true })])] }));
    renderAt();
    const b = await bar(/2 recordings are offline/);
    expect(document.querySelector(".notice .path")).toBeNull();
    expect(b.getByRole("button", { name: "Locate the missing files" })).toBeEnabled();
  });

  it("everything found: the bar goes and a toast says how many", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/Volumes/T7/b"] });
    answers({ found: [found("r1", "A.MP4"), found("r2", "B.MP4")], left: [] }, twoCams());
    renderAt();
    await press(await bar(/2 recordings were moved or deleted/));
    expect(await screen.findByText("Found 2 files")).toBeInTheDocument();
    expect(api.pick).toHaveBeenCalledWith("locate");
    expect(api.locate).toHaveBeenCalledWith("p1", ["/Volumes/T7/b"], undefined);
    await waitFor(() => expect(screen.queryByText(/moved or deleted/)).toBeNull());
  });

  it("some found: the toast counts them and the bar keeps the rest", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/Volumes/T7/b"] });
    answers({ found: [found("r2", "B.MP4")], left: [left({})] }, project({ cameras: [cam("Cam 1", [gone("r1", "/Volumes/T7/a/A.MP4"), rec("r2")])] }));
    renderAt();
    await press(await bar(/2 recordings were moved or deleted/));
    expect(await screen.findByText("Found 1 of 2 files")).toBeInTheDocument();
    expect(await screen.findByText(/1 recording was moved or deleted/)).toBeInTheDocument();
  });

  it("none found: says where it looked, and the line stays", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/Volumes/T7/Sets 2026"] });
    answers({ found: [], left: [left({}), left({ rec_id: "r2", file: "B.MP4" })] }, two());
    renderAt();
    const b = await bar(/2 recordings were moved or deleted/);
    await press(b);
    expect(await b.findByText("None of them are in Sets 2026.")).toHaveAttribute("role", "status");
    // asking again says what it finds now
    await userEvent.click(b.getByRole("button", { name: "Check again" }));
    expect(await b.findByText("Still not there.")).toBeInTheDocument();
    expect(b.queryByText(/None of them/)).toBeNull();
  });

  it("the picker closed: nothing is looked for and nothing is said", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockResolvedValue({ paths: [] });
    renderAt();
    const b = await bar(/2 recordings were moved or deleted/);
    await press(b);
    await waitFor(() => expect(b.getByRole("button", { name: "Locate the missing files" })).toBeEnabled());
    expect(api.locate).not.toHaveBeenCalled();
    expect(document.querySelector(".locate-line")).toBeNull();
  });

  it("while it looks both buttons wait, and a look that fails says so", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/Volumes/T7/b"] });
    let fail!: (e: unknown) => void;
    vi.mocked(api.locate).mockReturnValue(new Promise((_, no) => (fail = no)));
    renderAt();
    const b = await bar(/2 recordings were moved or deleted/);
    await press(b);
    expect(await b.findByRole("button", { name: "Looking…" })).toBeDisabled();
    expect(b.getByRole("button", { name: "Check again" })).toBeDisabled();
    await act(async () => fail(new ApiError(500, "boom", "")));
    expect(await b.findByRole("alert")).toHaveTextContent("Couldn't look there. Try again.");
    expect(b.getByRole("button", { name: "Locate the missing files" })).toBeEnabled();
  });

  it("a picker that can't open says so", async () => {
    getProject.mockResolvedValue(two());
    vi.mocked(api.pick).mockRejectedValue(new ApiError(500, "picker_failed", ""));
    renderAt();
    const b = await bar(/2 recordings were moved or deleted/);
    await press(b);
    expect(await b.findByRole("alert")).toHaveTextContent("Couldn't open the picker. Try again.");
  });
});

describe("keyboard, title and announcements", () => {
  it("⌥2 goes to Sync; ? opens the sheet, Esc closes it; keys are ignored in inputs", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("{Alt>}2{/Alt}");
    expect(screen.getByRole("link", { name: /^Sync/ })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("?");
    const sheet = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Go to Sync")).toBeInTheDocument();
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
    await waitFor(() => expect(document.title).toBe("50% · #012 Warehouse · BoothSync"));
    const finished = job("s", { kind: "sync", target: "r1", status: "done", progress: 1 });
    projectJobs.mockResolvedValue([finished]);
    await send({ type: "job", job: finished });
    await waitFor(() => expect(document.title).toBe("Ready to review · 2 need attention · #012 Warehouse · BoothSync"));
  });

  it("one thing needs attention, in the singular", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("manual_required", 0) } }));
    projectJobs.mockResolvedValue([job("s", { kind: "sync", target: "r1", status: "running", progress: 0.5 })]);
    renderAt();
    await waitFor(() => expect(document.title).toMatch(/^50%/));
    const finished = job("s", { kind: "sync", target: "r1", status: "done", progress: 1 });
    projectJobs.mockResolvedValue([finished]);
    await send({ type: "job", job: finished });
    await waitFor(() => expect(document.title).toMatch(/^Ready to review · 1 needs attention · /));
  });

  it("is not blocked by a stale failed sync job once it was retried (A)", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("ok") } }));
    projectJobs.mockResolvedValue([
      job("old", { kind: "sync", target: "r1", status: "failed", error: "x" }),
      job("s", { kind: "sync", target: "r1", status: "running", progress: 0.5 }),
    ]);
    renderAt();
    await waitFor(() => expect(document.title).toBe("50% · #012 Warehouse · BoothSync"));
    const finished = job("s", { kind: "sync", target: "r1", status: "done", progress: 1 });
    projectJobs.mockResolvedValue([job("old", { kind: "sync", target: "r1", status: "failed", error: "x" }), finished]);
    await send({ type: "job", job: finished });
    await waitFor(() => expect(document.title).toBe("Ready to review · #012 Warehouse · BoothSync"));
    expect(await screen.findByRole("link", { name: "Sync, done" })).toBeInTheDocument();
  });

  it("puts a failure first in the tab title (1)", async () => {
    projectJobs.mockResolvedValue([job("f", { kind: "proxy", target: "r1", status: "failed", error: "x" })]);
    renderAt();
    await waitFor(() => expect(document.title).toBe("1 failed · #012 Warehouse · BoothSync"));
  });

  it("a removed recording's failed job no longer counts in the tab title or the jobs button (2)", async () => {
    projectJobs.mockResolvedValue([job("f", { kind: "proxy", target: "removed", status: "failed", error: "x" })]);
    renderAt("/p/p1/drops");
    await waitFor(() => expect(document.title).toBe("Drops · #012 Warehouse · BoothSync"));
    expect(screen.queryByRole("button", { name: /failed/ })).toBeNull();
  });

  it("uses the screen name when idle: each Timeline step by its own name", async () => {
    renderAt("/p/p1/drops");
    await waitFor(() => expect(document.title).toBe("Drops · #012 Warehouse · BoothSync"));
    for (const [n, name] of [["4", "Cuts"], ["5", "Motion"], ["6", "Color"], ["7", "Clips"], ["8", "Export"]]) {
      await userEvent.keyboard(`{Alt>}${n}{/Alt}`);
      await waitFor(() => expect(document.title).toBe(`${name} · #012 Warehouse · BoothSync`));
    }
  });

  it("calls the Sync screen Sync in the tab title", async () => {
    renderAt("/p/p1/sync");
    await waitFor(() => expect(document.title).toBe("Sync · #012 Warehouse · BoothSync"));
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
    await waitFor(() => expect(live).toHaveTextContent("Sync done for Cam 2: Needs a look."));
  });
});

describe("review fixes", () => {
  const offlineProject = (files: string[][]) =>
    project({ cameras: [cam("Cam 1", files.map((f, i) => rec(`r${i}`, { offline: true, files: f })))] });

  it("names every drive when missing files sit on different volumes (2)", async () => {
    getProject.mockResolvedValue(offlineProject([["/Volumes/A/x/a.mp4"], ["/Volumes/B/y/b.mp4"]]));
    renderAt();
    const region = (await screen.findByText(/2 recordings are offline/)).closest(".notice") as HTMLElement;
    const paths = [...region.querySelectorAll(".path")].map((n) => n.textContent);
    expect(paths).toEqual(["/Volumes/A", "/Volumes/B"]);
    expect(region.querySelector(".path")).toHaveAttribute("title", "/Volumes/A");
  });

  it("gives Check again feedback: Checking… then Still offline. (3)", async () => {
    const offline = offlineProject([["/Volumes/A/x/a.mp4"]]);
    getProject.mockResolvedValue(offline);
    renderAt();
    const region = (await screen.findByText(/1 recording is offline/)).closest(".notice") as HTMLElement;
    let release!: (p: Project) => void;
    getProject.mockReturnValueOnce(new Promise((r) => (release = r)));
    await userEvent.click(within(region).getByRole("button", { name: "Check again" }));
    expect(within(region).getByRole("button", { name: "Checking…" })).toBeDisabled();
    await act(async () => release(offline));
    expect(await within(region).findByText("Still offline.")).toBeInTheDocument();
    expect(within(region).getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  it("engine-lost Try again checks the engine, shows Checking…, and clears the notice (3)", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(3000));
    let ok!: () => void;
    vi.mocked(api.health).mockReturnValue(new Promise((r) => (ok = () => r({} as never))));
    const before = getProject.mock.calls.length;
    await act(async () => screen.getByRole("button", { name: "Try again" }).click());
    expect(screen.getByRole("button", { name: "Checking…" })).toBeDisabled();
    await act(async () => ok());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getProject.mock.calls.length).toBe(before + 1);
  });

  it("moves focus into the jobs popover when it opens (4)", async () => {
    renderAt();
    await screen.findByRole("button", { name: /No jobs/ });
    await userEvent.keyboard("{Shift>}J{/Shift}");
    expect(screen.getByRole("dialog", { name: /Jobs/ }).contains(document.activeElement)).toBe(true);
  });

  it("closes the popover when a dialog opens and keeps the overlay above it (5)", async () => {
    renderAt();
    await userEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Keyboard shortcuts/ }));
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("ignores global keys under a modal, and ? toggles the sheet (6)", async () => {
    renderAt();
    await screen.findByText("#012 Warehouse");
    await userEvent.keyboard("?");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await userEvent.keyboard("{Alt>}3{/Alt}");
    expect(screen.getByRole("link", { name: "Import, done" })).toHaveAttribute("aria-current", "page");
    await userEvent.keyboard("{Shift>}J{/Shift}");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await userEvent.keyboard("?");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps cancelled jobs in their own group with matching badge, and row ETA (8, 12)", async () => {
    projectJobs.mockResolvedValue([job("c", { kind: "proxy", target: "r1", status: "cancelled", retryable: true })]);
    renderAt();
    const btn = await screen.findByRole("button", { name: /1 canceled/ });
    expect(btn.querySelector(".badge")).not.toBeNull();
    await userEvent.click(btn);
    const pop = screen.getByRole("dialog", { name: /Jobs/ });
    expect(within(pop).getByText("Canceled (1)")).toBeInTheDocument();
    expect(within(pop).queryByText("Failed")).toBeNull();
    expect(within(pop).getByRole("button", { name: /^Try again/ })).toBeInTheDocument();
  });

  it("shows a per-row ETA after 20 s and names the progress bar with the job title (12)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    const at = (p: number) => job("a", { kind: "proxy", target: "r1", status: "running", progress: p });
    projectJobs.mockResolvedValue([at(0.1)]);
    renderAt();
    await userEvent.click(await screen.findByRole("button", { name: /1 job/ }));
    const pop = screen.getByRole("dialog", { name: /Jobs/ });
    expect(within(pop).getByRole("progressbar", { name: "Preview · Cam 1 · r1" })).toBeInTheDocument();
    expect(pop.querySelector(".job-eta")).toBeNull();
    vi.setSystemTime(new Date("2026-11-16T12:00:30Z"));
    await send({ type: "job", job: at(0.4) });
    expect(pop.querySelector(".job-eta")).toHaveTextContent("· 1 min");
  });

  it("announces every completion in order, including identical messages, with the error line (13)", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")], "c1")] }));
    projectJobs.mockResolvedValue([
      job("a", { kind: "proxy", target: "r1", status: "running" }),
      job("b", { kind: "proxy", target: "r2", status: "running" }),
      job("c", { kind: "proxy", target: "r2", status: "running" }),
    ]);
    renderAt();
    await screen.findByText("#012 Warehouse");
    await quiet(); // what the Import screen asks for as it opens has come: none of it lands between the lines below
    const live = document.querySelector("[aria-live='polite']") as HTMLElement;
    await send({ type: "job", job: job("a", { kind: "proxy", target: "r1", status: "done" }) });
    await send({ type: "job", job: job("b", { kind: "proxy", target: "r2", status: "done" }) });
    await send({ type: "job", job: job("c", { kind: "proxy", target: "r2", status: "failed", error: "moov atom not found\ntrace", error_code: "cut_short", retryable: true }) });
    await waitFor(() => expect(live).toHaveTextContent("Preview done for Cam 1."));
    const first = live.textContent;
    await waitFor(() => expect(live.textContent).not.toBe(first), { timeout: 2500 });
    expect(live).toHaveTextContent("Preview done for Cam 1.");
    await waitFor(() => expect(live).toHaveTextContent("Preview failed for Cam 1. The file looks cut short."), { timeout: 2500 });
    await quiet();
  });

  it("shows one alert when the engine is down on home (10)", async () => {
    vi.mocked(api.listProjects).mockRejectedValue(new ApiError(0, "network", "down"));
    renderAt("/");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await send({ type: "disconnected" });
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("says '1 needs attention' in the singular", async () => {
    getProject.mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("needs_review") } }));
    renderAt();
    expect(await screen.findByRole("link", { name: "Sync, 1 needs attention" })).toBeInTheDocument();
  });
});

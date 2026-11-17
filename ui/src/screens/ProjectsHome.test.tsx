import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Health, Project, ProjectSummary } from "../api/types";
import { truncateMiddle } from "../lib/path";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { listProjects: vi.fn(), createProject: vi.fn(), pick: vi.fn(), health: vi.fn() } };
});

import { api } from "../api/client";
import ProjectsHome from "./ProjectsHome";

const listProjects = vi.mocked(api.listProjects);
const createProject = vi.mocked(api.createProject);
const pick = vi.mocked(api.pick);
const health = vi.mocked(api.health);

const summary = (over: Partial<ProjectSummary>): ProjectSummary => ({
  id: "a1",
  name: "Warehouse set",
  folder: "/Volumes/T7/Sets/012",
  created_at: "2026-11-10T12:00:00",
  camera_count: 3,
  offline: false,
  sync_summary: { ok: 3, review: 0, manual_required: 0, pending: 0 },
  ...over,
});

function renderHome() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<ProjectsHome />} />
        <Route path="/p/:id/import" element={<div>import screen {location.pathname}</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const newProjectButtons = () => screen.getAllByRole("button", { name: "New project" });

beforeEach(() => {
  vi.resetAllMocks();
  health.mockResolvedValue({ default_project_dir: "/Users/dj/SetCut/projects" } as Health);
});

describe("truncateMiddle", () => {
  it("keeps the start and the end", () => {
    expect(truncateMiddle("/a/b", 20)).toBe("/a/b");
    const out = truncateMiddle("/Volumes/T7/Sets/Long Folder Name/#012", 20);
    expect(out).toHaveLength(20);
    expect(out.startsWith("/Volumes")).toBe(true);
    expect(out.endsWith("#012")).toBe(true);
    expect(out).toContain("…");
  });
});

describe("ProjectsHome list", () => {
  it("lists newest first with camera count, date and path", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "old", name: "Basement", created_at: "2026-10-19T09:00:00", camera_count: 1, folder: "/Volumes/T7/Sets/010" }),
      summary({ id: "new", name: "Warehouse set", created_at: "2026-11-16T09:00:00" }),
    ]);
    renderHome();
    await screen.findByText("Warehouse set");
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]).getByText("Warehouse set")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Basement")).toBeInTheDocument();
    expect(within(rows[0]).getByText("3 cameras")).toBeInTheDocument();
    expect(within(rows[1]).getByText("1 camera")).toBeInTheDocument();
    expect(within(rows[0]).getByText("16 Nov 2026")).toHaveClass("mono");
    expect(within(rows[0]).getByText("/Volumes/T7/Sets/012")).toHaveAttribute("title", "/Volumes/T7/Sets/012");
    expect(within(rows[0]).getByRole("link", { name: "Open Warehouse set" })).toHaveAttribute("href", "/p/new/import");
  });

  it("middle-truncates a long folder path but keeps the full path in title", async () => {
    const long = "/Volumes/Samsung T7 Shield/Sets/2026/#012 Warehouse Panorama Bar";
    listProjects.mockResolvedValue([summary({ folder: long })]);
    renderHome();
    const path = await screen.findByTitle(long);
    expect(path.textContent).toContain("…");
    expect(path.textContent!.endsWith("Panorama Bar")).toBe(true);
  });

  it("shows offline rows as Connect drive with a description, not a disabled button", async () => {
    listProjects.mockResolvedValue([summary({ id: "b2", name: "Rooftop", offline: true, folder: "/Volumes/T7/Sets/011", sync_summary: null })]);
    renderHome();
    const row = (await screen.findByText("Rooftop")).closest("li") as HTMLElement;
    expect(within(row).getByText("Connect drive")).toBeInTheDocument();
    expect(within(row).queryByRole("link")).toBeNull();
    expect(within(row).queryByRole("button")).toBeNull();
    expect(within(row).getByText("Offline")).toHaveClass("badge", "offline");
    const desc = document.getElementById(row.getAttribute("aria-describedby")!)!;
    expect(desc).toHaveTextContent("Offline. Connect the drive with /Volumes/T7/Sets/011 to open.");
    expect(row).toHaveClass("offline");
  });

  it("shows one sync badge per row", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "1", name: "A", created_at: "2026-11-05T00:00:00", sync_summary: { ok: 1, review: 1, manual_required: 1, pending: 2 } }),
      summary({ id: "2", name: "B", created_at: "2026-11-04T00:00:00", sync_summary: { ok: 1, review: 0, manual_required: 0, pending: 2 } }),
      summary({ id: "3", name: "C", created_at: "2026-11-03T00:00:00", sync_summary: { ok: 2, review: 0, manual_required: 0, pending: 0 } }),
      summary({ id: "4", name: "D", created_at: "2026-11-02T00:00:00", sync_summary: { ok: 0, review: 1, manual_required: 0, pending: 0 } }),
      summary({ id: "5", name: "E", created_at: "2026-11-01T00:00:00", sync_summary: { ok: 0, review: 0, manual_required: 0, pending: 0 } }),
    ]);
    renderHome();
    await screen.findByText("A");
    const badge = (n: string) => (screen.getByText(n).closest("li") as HTMLElement).querySelectorAll(".badge:not(.offline-flag)");
    const a = within(screen.getByText("A").closest("li")!);
    expect(a.getByText("1 needs offset")).toHaveClass("manual");
    expect(a.getByText("1 needs review")).toHaveClass("review");
    expect(a.getByText("2 not synced")).toBeInTheDocument();
    expect(within(screen.getByText("B").closest("li")!).getByText("2 not synced")).toHaveClass("offline");
    expect(within(screen.getByText("C").closest("li")!).getByText("Synced")).toHaveClass("ok");
    expect(within(screen.getByText("D").closest("li")!).getByText("1 needs review")).toHaveClass("review");
    expect(badge("E")).toHaveLength(0);
  });

  it("shows 3 skeleton rows while loading", () => {
    listProjects.mockReturnValue(new Promise(() => {}));
    renderHome();
    expect(document.querySelectorAll(".rows .skeleton")).toHaveLength(3);
    expect(screen.queryByText("Loading projects...")).toBeNull();
  });

  it("shows an empty state with the primary New project inside the panel", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const text = await screen.findByText("No projects yet. Create one to start syncing footage.");
    const panel = text.closest(".panel") as HTMLElement;
    expect(within(panel).getByRole("button", { name: "New project" })).toHaveClass("primary");
    const [header] = newProjectButtons();
    expect(header).not.toHaveClass("primary");
  });

  it("shows an error with retry and the SetCut.command hint", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    listProjects.mockResolvedValueOnce([summary({})]);
    renderHome();
    expect(await screen.findByRole("alert")).toHaveTextContent("Start it with SetCut.command");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Warehouse set")).toBeInTheDocument();
  });

  it("refetches on window focus without blanking the list", async () => {
    listProjects.mockResolvedValue([summary({ offline: true })]);
    renderHome();
    await screen.findByText("Connect drive");
    listProjects.mockResolvedValue([summary({ offline: false })]);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByText("Warehouse set")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Open Warehouse set" })).toBeInTheDocument();
  });

  it("opens a project by clicking its row", async () => {
    listProjects.mockResolvedValue([summary({})]);
    renderHome();
    await userEvent.click(await screen.findByText("3 cameras"));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });
});

describe("ProjectsHome keyboard", () => {
  it("moves the selection with arrows and opens with Enter, no-op when offline", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "new", name: "Warehouse set", created_at: "2026-11-16T09:00:00" }),
      summary({ id: "off", name: "Rooftop", offline: true, created_at: "2026-11-02T09:00:00" }),
    ]);
    renderHome();
    await screen.findByText("Warehouse set");
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByText("Warehouse set").closest("li")).toHaveClass("selected");
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByText("Rooftop").closest("li")).toHaveClass("selected");
    expect(screen.getByText("Warehouse set").closest("li")).not.toHaveClass("selected");
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByText(/import screen/)).toBeNull();
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("opens the dialog with N, but not while typing", async () => {
    listProjects.mockResolvedValue([summary({})]);
    renderHome();
    await screen.findByText("Warehouse set");
    await userEvent.keyboard("n");
    const dialog = screen.getByRole("dialog");
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveFocus();
    await userEvent.keyboard("nn");
    expect(name).toHaveValue("nn");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});

describe("New project dialog", () => {
  async function openDialog() {
    await screen.findByText(/No projects yet/);
    await userEvent.click(newProjectButtons()[0]);
    return screen.getByRole("dialog", { name: "New project" });
  }

  it("shows the real default folder and the hint, then closes on Esc returning focus", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    expect(await within(dialog).findByText("/Users/dj/SetCut/projects")).toHaveClass("mono", "path");
    expect(within(dialog).getByText("Put it on the drive with your footage.")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(newProjectButtons()[0]).toHaveFocus();
  });

  it("shows a picker-busy state while Finder is open", async () => {
    listProjects.mockResolvedValue([]);
    let resolve!: (v: { paths: string[] }) => void;
    pick.mockReturnValue(new Promise((r) => (resolve = r)));
    renderHome();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose folder" }));
    const busy = within(dialog).getByRole("button", { name: "Choose folder…" });
    expect(busy).toBeDisabled();
    expect(within(dialog).getByText("Finder picker is open. It may be behind this window.")).toBeInTheDocument();
    await act(async () => resolve({ paths: ["/Volumes/set"] }));
    expect(within(dialog).getByText("/Volumes/set")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Choose folder" })).toBeEnabled();
  });

  it("ignores Esc and Cancel while creating (minor)", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockReturnValue(new Promise(() => {}));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("keeps typed input: Esc and a scrim click don't close it once a name is typed", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "New project" })).toBeInTheDocument();
    await userEvent.click(dialog.parentElement!); // the scrim
    expect(screen.getByRole("dialog", { name: "New project" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("previews the project folder inside the default location", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    await within(dialog).findByText("/Users/dj/SetCut/projects");
    expect(within(dialog).queryByText(/Project folder:/)).toBeNull();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday: set");
    expect(within(dialog).getByText("/Users/dj/SetCut/projects/Friday- set")).toHaveClass("mono");
    expect(within(dialog).getByText(/Project folder:/)).toBeInTheDocument();
  });

  it("previews the project folder inside a picked folder", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/Sets"] });
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday set");
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose folder" }));
    expect(await within(dialog).findByText("/Volumes/T7/Sets/Friday set")).toBeInTheDocument();
    expect(within(dialog).getByText("SetCut makes the project folder inside the folder you choose.")).toBeInTheDocument();
  });

  it("maps project_exists to plain copy", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "project_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "There's already a SetCut project there. Choose another folder or name.",
    );
  });

  it("maps a folder_exists error to plain copy (9)", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "folder_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("That folder already has a SetCut project. Choose another.");
  });

  it("creates a project with a picked folder and navigates to import", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/set"] });
    createProject.mockResolvedValue({ id: "new1" } as Project);
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday set");
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose folder" }));
    expect(await within(dialog).findByText("/Volumes/set")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("Friday set", "/Volumes/set"));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("submits with Enter, shows Creating… and surfaces errors under the fields", async () => {
    listProjects.mockResolvedValue([]);
    let reject!: (e: Error) => void;
    createProject.mockReturnValue(new Promise((_, r) => (reject = r)));
    renderHome();
    const dialog = await openDialog();
    const create = within(dialog).getByRole("button", { name: "Create project" });
    expect(create).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(within(dialog).getByRole("button", { name: "Creating…" })).toBeDisabled();
    await act(async () => reject(new ApiError(500, "boom", "disk full")));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("disk full");
    expect(createProject).toHaveBeenCalledWith("X", undefined);
    expect(within(dialog).getByRole("button", { name: "Create project" })).toBeEnabled();
  });
});

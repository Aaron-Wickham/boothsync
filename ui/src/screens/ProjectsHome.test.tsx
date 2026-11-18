import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { ApiError } from "../api/client";
import type { Health, Project, ProjectSummary } from "../api/types";
import { truncateMiddle } from "../lib/path";
import { useEngineLost } from "../lib/engine";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { listProjects: vi.fn(), createProject: vi.fn(), pick: vi.fn(), health: vi.fn() } };
});

vi.mock("../lib/engine", async (orig) => {
  const actual = await orig<typeof import("../lib/engine")>();
  return { ...actual, useEngineLost: vi.fn(() => false) };
});

import { api } from "../api/client";
import ProjectsHome from "./ProjectsHome";

const listProjects = vi.mocked(api.listProjects);
const createProject = vi.mocked(api.createProject);
const pick = vi.mocked(api.pick);
const health = vi.mocked(api.health);
const engineLost = vi.mocked(useEngineLost);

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
  engineLost.mockReturnValue(false);
  health.mockResolvedValue({ default_project_dir: "/Users/dj/MultiCut/projects" } as Health);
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
    expect(within(rows[0]).getByRole("link", { name: "Warehouse set" })).toHaveAttribute("href", "/p/new/import");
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
    const row = (await screen.findByText("Rooftop", { selector: ".rows .name" })).closest("li") as HTMLElement;
    expect(within(row).getByText("Connect drive")).toBeInTheDocument();
    expect(within(row).queryByRole("link")).toBeNull();
    expect(within(row).queryByRole("button")).toBeNull();
    expect(within(row).getByText("Offline")).toHaveClass("badge", "offline");
    const desc = document.getElementById(row.getAttribute("aria-describedby")!)!;
    expect(desc).toHaveTextContent("Offline. Connect the drive with /Volumes/T7/Sets/011 to open.");
    expect(row).toHaveClass("offline");
  });

  it("makes each row one link named by the project, described by its folder", async () => {
    listProjects.mockResolvedValue([summary({ id: "new", name: "Warehouse set" })]);
    renderHome();
    const link = await screen.findByRole("link", { name: "Warehouse set" });
    expect(link).toHaveAttribute("href", "/p/new/import");
    expect(document.getElementById(link.getAttribute("aria-describedby")!)).toHaveTextContent("Folder /Volumes/T7/Sets/012");
    const row = link.closest("li") as HTMLElement;
    expect(within(row).getAllByRole("link")).toHaveLength(1);
    expect(within(row).queryByRole("button")).toBeNull();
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
    expect(a.getByText("1 needs a listen")).toHaveClass("review");
    expect(a.getByText("2 not synced")).toBeInTheDocument();
    expect(within(screen.getByText("B").closest("li")!).getByText("2 not synced")).toHaveClass("offline");
    expect(within(screen.getByText("C").closest("li")!).getByText("Synced")).toHaveClass("ok");
    expect(within(screen.getByText("D").closest("li")!).getByText("1 needs a listen")).toHaveClass("review");
    expect(badge("E")).toHaveLength(0);
  });

  it("the path sits above the stretched row link (its tooltip shows); the name link has no underline at rest (18)", () => {
    // a variable path: Vite rewrites a literal new URL(..., import.meta.url) into a served asset URL
    const file = "../styles/app.css";
    const css = readFileSync(new URL(file, import.meta.url), "utf8");
    expect(css).toMatch(/\.rows\.projects \.path \{[^}]*position: relative;[^}]*z-index: var\(--z-1\);/);
    expect(css).toMatch(/\.rows\.projects \.row-link \{[^}]*text-decoration: none;/);
  });

  it("says need a listen in the plural (5)", async () => {
    listProjects.mockResolvedValue([summary({ name: "A", sync_summary: { ok: 0, review: 2, manual_required: 0, pending: 0 } })]);
    renderHome();
    expect(await screen.findByText("2 need a listen")).toHaveClass("badge", "review");
    expect(screen.queryByText(/review/)).toBeNull();
  });

  it("shows 3 skeleton rows while loading", () => {
    listProjects.mockReturnValue(new Promise(() => {}));
    renderHome();
    expect(document.querySelectorAll(".rows .skeleton")).toHaveLength(3);
    expect(screen.queryByText("Loading projects...")).toBeNull();
  });

  it("shows the empty state with its primary New project and no strip", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    expect(await screen.findByRole("heading", { name: "Start your first project" })).toBeInTheDocument();
    expect(
      screen.getByText("Make one project per set, on the drive with your footage. You'll add the master audio and each camera next."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Next step" })).toBeNull();
    const buttons = newProjectButtons();
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveClass("primary");
  });

  it("shows an error with Try again and the MultiCut.command hint", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    listProjects.mockResolvedValueOnce([summary({})]);
    renderHome();
    expect(await screen.findByRole("alert")).toHaveTextContent("Start it with MultiCut.command");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Warehouse set")).toBeInTheDocument();
  });

  it("a load error from the engine says it plainly, never the engine's own text", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(500, "internal", "Traceback: KeyError 'folder'"));
    renderHome();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load projects. Try again.");
    expect(alert).not.toHaveTextContent("Traceback");
  });

  it("refetches on window focus without blanking the list", async () => {
    listProjects.mockResolvedValue([summary({ offline: true })]);
    renderHome();
    await screen.findByText("Connect drive");
    listProjects.mockResolvedValue([summary({ offline: false })]);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getAllByText(/Warehouse set/).length).toBeGreaterThan(0);
    expect(await screen.findByRole("link", { name: "Warehouse set" })).toBeInTheDocument();
  });

  it("opens a project through its row link", async () => {
    listProjects.mockResolvedValue([summary({})]);
    renderHome();
    await userEvent.click(await screen.findByRole("link", { name: "Warehouse set" }));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });
});

describe("ProjectsHome next step", () => {
  it("offers to open the newest project, with New project secondary and one amber button", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "old", name: "Basement", created_at: "2026-10-19T09:00:00" }),
      summary({ id: "new", name: "Warehouse set", created_at: "2026-11-16T09:00:00", sync_summary: { ok: 1, review: 1, manual_required: 1, pending: 0 } }),
    ]);
    renderHome();
    const strip = await screen.findByRole("region", { name: "Next step" });
    expect(within(strip).getByText("Pick up where you left off.")).toBeInTheDocument();
    expect(strip).toHaveTextContent("Warehouse set is your newest project. 2 recordings need a listen.");
    expect(within(strip).getByRole("link", { name: "Open Warehouse set" })).toHaveClass("btn", "primary");
    expect(within(strip).getByRole("button", { name: "New project" })).not.toHaveClass("primary");
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Start your first project" })).toBeNull();
  });

  it("says 1 recording needs a listen, and nothing when none do", async () => {
    listProjects.mockResolvedValue([summary({ sync_summary: { ok: 2, review: 1, manual_required: 0, pending: 0 } })]);
    renderHome();
    expect(await screen.findByRole("region", { name: "Next step" })).toHaveTextContent("Warehouse set is your newest project. 1 recording needs a listen.");
  });

  it("with the newest offline, makes New project primary and offers the newest online one", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "off", name: "Rooftop", offline: true, created_at: "2026-11-16T09:00:00" }),
      summary({ id: "on", name: "Basement", created_at: "2026-11-02T09:00:00" }),
      summary({ id: "on2", name: "Cellar", created_at: "2026-10-02T09:00:00" }),
    ]);
    renderHome();
    const strip = await screen.findByRole("region", { name: "Next step" });
    expect(within(strip).getByText("Pick up where you left off.")).toBeInTheDocument();
    expect(strip).toHaveTextContent("Rooftop is offline. Connect its drive, or open Basement.");
    expect(within(strip).getByRole("button", { name: "New project" })).toHaveClass("primary");
    const open = within(strip).getByRole("link", { name: "Open Basement" });
    expect(open).toHaveClass("btn");
    expect(open).not.toHaveClass("primary");
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("with every project offline, has only New project", async () => {
    listProjects.mockResolvedValue([summary({ name: "Rooftop", offline: true, sync_summary: null })]);
    renderHome();
    const strip = await screen.findByRole("region", { name: "Next step" });
    expect(within(strip).getByText("Your projects are offline.")).toBeInTheDocument();
    expect(within(strip).getByText("Connect their drive to open them, or start a new project.")).toBeInTheDocument();
    expect(within(strip).queryByText("Pick up where you left off.")).toBeNull();
    expect(within(strip).getByRole("button", { name: "New project" })).toHaveClass("primary");
    expect(within(strip).queryByRole("link")).toBeNull();
  });

  it("disables New project with a visible reason when the engine is lost", async () => {
    engineLost.mockReturnValue(true);
    listProjects.mockResolvedValue([summary({})]);
    renderHome();
    const btn = await screen.findByRole("button", { name: "New project" });
    expect(btn).toBeDisabled();
    const reason = screen.getByText("Can't reach the engine.");
    expect(btn.getAttribute("aria-describedby")).toBe(reason.id);
    await userEvent.keyboard("n");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("ProjectsHome keyboard", () => {
  it("moves focus between row links with the arrows; offline rows are skipped", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "new", name: "Warehouse set", created_at: "2026-11-16T09:00:00" }),
      summary({ id: "off", name: "Rooftop", offline: true, created_at: "2026-11-10T09:00:00" }),
      summary({ id: "old", name: "Basement", created_at: "2026-11-02T09:00:00" }),
    ]);
    renderHome();
    await screen.findByRole("link", { name: "Warehouse set" });
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "Warehouse set" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("link", { name: "Basement" })).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    expect(screen.getByRole("link", { name: "Warehouse set" })).toHaveFocus();
  });

  it("opens the focused row with Enter", async () => {
    listProjects.mockResolvedValue([summary({ id: "new", name: "Warehouse set" })]);
    renderHome();
    await screen.findByRole("link", { name: "Warehouse set" });
    await userEvent.keyboard("{ArrowDown}{Enter}");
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
    await screen.findByRole("heading", { name: "Start your first project" });
    await userEvent.click(newProjectButtons()[0]);
    return screen.getByRole("dialog", { name: "New project" });
  }

  it("shows the real default folder and the hint, then closes on Esc returning focus", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    expect(await within(dialog).findByText("/Users/dj/MultiCut/projects")).toHaveClass("mono", "path");
    expect(within(dialog).getByText("Put it on the drive with your footage.")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(newProjectButtons()[0]).toHaveFocus();
  });

  it("hints the name instead of a placeholder, and explains why Create is disabled", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    const name = within(dialog).getByLabelText("Name");
    expect(name).not.toHaveAttribute("placeholder");
    expect(within(dialog).getByText("For example: #013 Panorama Bar")).toBeInTheDocument();
    const create = within(dialog).getByRole("button", { name: "Create project" });
    const reason = within(dialog).getByText("Give the project a name to create it.");
    expect(create).toBeDisabled();
    expect(create.getAttribute("aria-describedby")).toBe(reason.id);
    await userEvent.type(name, "Friday");
    expect(create).toBeEnabled();
    expect(within(dialog).queryByText("Give the project a name to create it.")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveClass("btn");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).not.toHaveClass("ghost");
  });

  it("resets a chosen folder with Use default folder", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/set"] });
    renderHome();
    const dialog = await openDialog();
    expect(within(dialog).queryByRole("button", { name: "Use default folder" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose folder" }));
    expect(await within(dialog).findByText("/Volumes/set")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use default folder" }));
    expect(await within(dialog).findByText("/Users/dj/MultiCut/projects")).toBeInTheDocument();
    expect(within(dialog).queryByText("/Volumes/set")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Use default folder" })).toBeNull();
  });

  it("returns focus to the New project button in the strip after N and Esc", async () => {
    listProjects.mockResolvedValue([summary({})]);
    renderHome();
    await screen.findByRole("region", { name: "Next step" });
    await userEvent.keyboard("n{Escape}");
    expect(screen.getByRole("button", { name: "New project" })).toHaveFocus();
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
    await within(dialog).findByText("/Users/dj/MultiCut/projects");
    expect(within(dialog).queryByText(/Project folder:/)).toBeNull();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday: set");
    expect(within(dialog).getByText("/Users/dj/MultiCut/projects/Friday- set")).toHaveClass("mono");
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
    expect(within(dialog).getByText("MultiCut makes the project folder inside the folder you choose.")).toBeInTheDocument();
  });

  it("maps project_exists to plain copy", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "project_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "There's already a MultiCut project there. Choose another folder or name.",
    );
  });

  it("maps a folder_exists error to plain copy (9)", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "folder_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("That folder already has a MultiCut project. Choose another.");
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

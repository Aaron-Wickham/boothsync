import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Project, ProjectSummary } from "../api/types";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { listProjects: vi.fn(), createProject: vi.fn(), pick: vi.fn() },
  };
});

import { api } from "../api/client";
import ProjectsHome from "./ProjectsHome";

const listProjects = vi.mocked(api.listProjects);
const createProject = vi.mocked(api.createProject);
const pick = vi.mocked(api.pick);

const summary = (over: Partial<ProjectSummary>): ProjectSummary => ({
  id: "a1",
  name: "Warehouse set",
  folder: "/x/a1",
  created_at: "2026-11-10T12:00:00",
  camera_count: 3,
  offline: false,
  ...over,
});

function renderHome() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<ProjectsHome />} />
        <Route path="/p/:id/import" element={<div>import screen</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("ProjectsHome", () => {
  it("lists projects with camera count and disables offline ones", async () => {
    listProjects.mockResolvedValue([summary({}), summary({ id: "b2", name: "Club night", camera_count: 1, offline: true })]);
    renderHome();
    expect(await screen.findByText("Warehouse set")).toBeInTheDocument();
    expect(screen.getByText("3 cameras")).toBeInTheDocument();
    expect(screen.getByText("1 camera")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Warehouse set" })).toHaveAttribute("href", "/p/a1/import");
    const offline = screen.getByRole("button", { name: "Open Club night" });
    expect(offline).toBeDisabled();
    expect(screen.getByText("Offline")).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    expect(await screen.findByText(/No projects yet/)).toBeInTheDocument();
  });

  it("shows an error with retry", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    listProjects.mockResolvedValueOnce([summary({})]);
    renderHome();
    expect(await screen.findByRole("alert")).toHaveTextContent(/engine/i);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Warehouse set")).toBeInTheDocument();
  });

  it("creates a project with a picked folder and navigates to import", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/set"] });
    createProject.mockResolvedValue({ id: "new1" } as Project);
    renderHome();
    await screen.findByText(/No projects yet/);
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday set");
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose folder" }));
    expect(await within(dialog).findByText("/Volumes/set")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("Friday set", "/Volumes/set"));
    expect(await screen.findByText("import screen")).toBeInTheDocument();
  });

  it("creates without a folder and surfaces create errors", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValueOnce(new ApiError(500, "boom", "disk full"));
    renderHome();
    await screen.findByText(/No projects yet/);
    await userEvent.click(screen.getByRole("button", { name: "New project" }));
    const dialog = screen.getByRole("dialog");
    const create = within(dialog).getByRole("button", { name: "Create project" });
    expect(create).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X");
    await userEvent.click(create);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("disk full");
    expect(createProject).toHaveBeenCalledWith("X", undefined);
  });
});

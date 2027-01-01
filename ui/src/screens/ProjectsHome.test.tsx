import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Health, Project, ProjectHome, ProjectSummary } from "../api/types";
import { truncateMiddle } from "../lib/path";
import { useEngineLost } from "../lib/engine";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { listProjects: vi.fn(), createProject: vi.fn(), pick: vi.fn(), health: vi.fn() }, openProjectFolder: vi.fn(), removeProject: vi.fn() };
});

vi.mock("../lib/engine", async (orig) => {
  const actual = await orig<typeof import("../lib/engine")>();
  return { ...actual, useEngineLost: vi.fn(() => false) };
});

import { api, openProjectFolder, removeProject } from "../api/client";
import { ToastProvider } from "../ui/Toast";
import { lengthWords } from "../lib/lengthWords";
import { ago } from "../lib/projectFacts";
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
        <Route path="/p/:id" element={<div>the project, at its next step</div>} />
      </Routes>
    </MemoryRouter>,
  );
}


beforeEach(() => {
  vi.resetAllMocks();
  engineLost.mockReturnValue(false);
  health.mockResolvedValue({ default_project_dir: "/Users/dj/BoothSync/projects" } as Health);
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

const NOW = Date.parse("2026-11-19T12:00:00Z");

const home = (over: Partial<ProjectHome> = {}): ProjectHome => ({
  modified_at: "2026-11-19T11:48:00Z",
  exported_at: null,
  duration_s: 1884,
  songs: 8,
  drops: 13,
  strip: { songs: [[0, 0.5], [0.5, 1]], drops: [0.25, 0.75] },
  stage: { key: "export", label: "Ready to export", tone: "ok", step: "export" },
  thumb_key: "k1",
  ...over,
});

describe("ago and lengthWords", () => {
  it("says how long ago, then the date", () => {
    expect(ago("2026-11-19T11:59:30Z", NOW)).toBe("just now");
    expect(ago("2026-11-19T11:48:00Z", NOW)).toBe("12 min ago");
    expect(ago("2026-11-19T09:00:00Z", NOW)).toBe("3 h ago");
    expect(ago("2026-11-18T09:00:00Z", NOW)).toBe("yesterday");
    expect(ago("2026-11-14T09:00:00Z", NOW)).toBe("5 days ago");
    expect(ago("2026-10-02T09:00:00Z", NOW)).toBe("Oct 2, 2026");
  });
  it("says a set's length in words", () => {
    expect(lengthWords(1884)).toBe("31 min");
    expect(lengthWords(3725)).toBe("1 h 2 min");
  });
});

describe("ProjectsHome", () => {
  it("puts the newest-edited project in Continue, once, as the one white button; New set is plain", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "old", name: "Basement", created_at: "2026-11-18T09:00:00", home: home({ modified_at: "2026-11-01T09:00:00Z" }) }),
      summary({ id: "new", name: "Warehouse set", created_at: "2026-10-01T09:00:00", camera_count: 2, home: home() }),
    ]);
    renderHome();
    const cont = await screen.findByRole("region", { name: "Warehouse set" });
    expect(cont).toHaveTextContent("31 min · edited");
    expect(within(cont).getByText("Ready to export")).toBeInTheDocument();
    const go = within(cont).getByRole("link", { name: "Continue to Export" });
    expect(go).toHaveAttribute("href", "/p/new/export");
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /New set/ })).not.toHaveClass("primary");
    expect(go).toHaveClass("primary");
    // the whole card opens it, through that one link: no second click target inside
    expect(within(cont).getAllByRole("link")).toEqual([go]);
    expect(go).toHaveClass("project-link");
    const steps = within(within(cont).getByRole("list", { name: "Steps" })).getAllByRole("listitem");
    // every step says its name
    expect(steps.map((li) => li.textContent?.replace(", done", ""))).toEqual(["Import", "Sync", "Drops", "Cuts", "Motion", "Color", "Clips", "Export"]);
    expect(steps.map((s) => s.textContent)).toHaveLength(8);
    // it is not a tile as well
    expect(within(screen.getByRole("region", { name: "Other projects" })).getAllByRole("link").map((l) => l.getAttribute("aria-label"))).toEqual(["Basement"]);
    expect(cont.querySelector("img")).toHaveAttribute("src", "/api/projects/new/thumb?k=k1");
  });

  it("with no project that can be opened, New set is the white button", async () => {
    listProjects.mockResolvedValue([summary({ id: "off", name: "Basement", offline: true, home: null })]);
    renderHome();
    await screen.findAllByText("Basement");
    expect(screen.queryByRole("link", { name: /^Continue to/ })).toBeNull();
    expect(screen.getByRole("button", { name: /New set/ })).toHaveClass("primary");
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("shows the other projects as tiles, newest edit first, each opening at its next step", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "z9", name: "Newest set", home: home({ modified_at: "2026-11-30T09:00:00Z" }) }),
      summary({ id: "a", name: "Basement", home: home({ modified_at: "2026-11-01T09:00:00Z", stage: { key: "drops", label: "3 drops to check", tone: "review", step: "drops" } }) }),
      summary({ id: "b", name: "Warehouse set", home: home() }),
    ]);
    renderHome();
    const all = await screen.findByRole("region", { name: /projects/ });
    const links = within(all).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("aria-label"))).toEqual(["Warehouse set", "Basement"]);
    expect(links[1]).toHaveAttribute("href", "/p/a/drops");
    expect(within(links[1]).getByText("3 drops to check", { selector: ".badge" })).toHaveClass("review");
    expect(document.getElementById(links[1].getAttribute("aria-describedby")!)).toHaveTextContent(
      "3 drops to check, 8 songs, 13 drops, 3 cameras, edited",
    );
  });

  it("shows a project without a picture or songs plainly", async () => {
    listProjects.mockResolvedValue([
      summary({ home: home({ thumb_key: null, strip: null, songs: 0, drops: 0, duration_s: null, stage: { key: "footage", label: "Add footage", tone: "muted", step: "import" } }) }),
    ]);
    renderHome();
    const cont = await screen.findByRole("region", { name: "Warehouse set" });
    expect(cont.querySelector("img")).toBeNull();
    expect(cont.querySelector(".ui-tile-picture.none")).not.toBeNull();
    expect(within(cont).getByRole("link", { name: "Continue to Import" })).toHaveAttribute("href", "/p/a1/import");
    expect(cont).toHaveTextContent(/edited/);
  });

  it("dims an offline project: no link, the drive to connect", async () => {
    listProjects.mockResolvedValue([summary({ id: "b2", name: "Rooftop", offline: true, folder: "/Volumes/T7/Sets/011", sync_summary: null, home: null })]);
    renderHome();
    const card = (await screen.findByText("Rooftop")).closest(".card") as HTMLElement;
    expect(card).toHaveClass("offline");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(within(card).getByText("Drive offline")).toBeInTheDocument();
    expect(card).toHaveTextContent("Connect the drive with /Volumes/T7/Sets/011");
    expect(screen.queryByRole("region", { name: "Rooftop" })).toBeNull();
  });

  it("with only the footage's drive away, the card still opens the project and names that drive", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "new", name: "Warehouse set", home: home({ modified_at: "2026-11-16T09:00:00Z" }) }),
      summary({ id: "b2", name: "Rooftop", offline: true, offline_folder: "/Volumes/T7/GOPRO 2", home: home({ modified_at: "2026-11-02T09:00:00Z" }) }),
    ]);
    renderHome();
    const card = await screen.findByRole("link", { name: "Rooftop" });
    expect(within(card).getByText("Drive offline")).toBeInTheDocument();
    expect(card).toHaveTextContent("Connect the drive with /Volumes/T7/GOPRO 2");
  });

  it("adds Find a set only past 8 projects", async () => {
    const many = Array.from({ length: 9 }, (_, i) => summary({ id: `p${i}`, name: `Set ${i}`, home: home({ modified_at: `2026-11-1${i}T09:00:00Z` }) }));
    listProjects.mockResolvedValue(many.slice(0, 8));
    const { unmount } = renderHome();
    await screen.findByRole("region", { name: /projects/ });
    expect(screen.queryByRole("searchbox", { name: "Find a set" })).toBeNull();
    unmount();
    listProjects.mockResolvedValue(many);
    renderHome();
    const find = await screen.findByRole("searchbox", { name: "Find a set" });
    await userEvent.type(find, "set 3");
    const all = screen.getByRole("region", { name: /projects/ });
    expect(within(all).getAllByRole("link").map((l) => l.getAttribute("aria-label"))).toEqual(["Set 3"]);
    expect(all).toHaveTextContent("1 of 9");
  });

  it("offers Copy folder path on right-click", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    listProjects.mockResolvedValue([summary({ home: home() }), summary({ id: "z9", name: "Newest set", home: home({ modified_at: "2026-11-30T09:00:00Z" }) })]);
    renderHome();
    const all = await screen.findByRole("region", { name: /projects/ });
    await userEvent.pointer({ keys: "[MouseRight]", target: within(all).getByRole("link") });
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy folder path" }));
    expect(writeText).toHaveBeenCalledWith("/Volumes/T7/Sets/012");
  });

  it("shows skeletons while loading", () => {
    listProjects.mockReturnValue(new Promise(() => {}));
    renderHome();
    expect(document.querySelectorAll(".card-grid .skeleton")).toHaveLength(3);
    expect(screen.getByRole("status")).toHaveTextContent("Loading projects");
  });

  it("a first launch (no projects): one question, its two answers side by side, each with its own folder", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    expect(await screen.findByRole("heading", { name: "What did you film?" })).toBeInTheDocument();
    for (const [name, folder, fact] of [
      ["One set", "Choose set folder…", "You get one project to edit"],
      ["A whole event", "Choose event folder…", "You mark the sets and get a project for each"],
    ]) {
      const way = within(screen.getByRole("region", { name }));
      expect(way.getByRole("button", { name: folder })).toHaveClass("primary");
      expect(way.getByText(fact)).toBeInTheDocument();
      expect(way.getByText("or drop it here")).toBeInTheDocument();
    }
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(2);
    expect(screen.queryByRole("navigation", { name: "Projects home" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Start an empty project" }));
    expect(screen.getByRole("dialog", { name: "What did you film?" })).toBeInTheDocument();
  });

  it("an event folder, picked or dropped, makes an event; a failure is said in its own panel", async () => {
    vi.stubGlobal("boothsync", { isApp: true, pathForFile: (f: File) => `/nights/${f.name}` });
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValueOnce(new ApiError(409, "project_exists", "")).mockResolvedValue({ id: "n1" } as Project);
    renderHome();
    const way = await screen.findByRole("region", { name: "A whole event" });
    fireEvent.drop(way, dropFolders("NYE"));
    expect(await within(way).findByRole("alert")).toHaveTextContent("There's already a project with that name.");
    expect(createProject).toHaveBeenLastCalledWith("NYE", undefined, true);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/New Year"] });
    await userEvent.click(within(way).getByRole("button", { name: "Choose event folder…" }));
    expect(createProject).toHaveBeenLastCalledWith("New Year", undefined, true);
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  const dropFolders = (...names: string[]) => ({
    dataTransfer: { files: names.map((n) => new File([""], n)), items: names.map((n) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory: !n.includes(".") }) })) },
  });

  it("a drop on the welcome: one folder makes the project; two, a file, or any while BoothSync is away make none", async () => {
    vi.stubGlobal("boothsync", { isApp: true, pathForFile: (f: File) => `/sets/${f.name}` });
    listProjects.mockResolvedValue([]);
    createProject.mockResolvedValue({ id: "n1" } as Project);
    renderHome();
    await screen.findByRole("heading", { name: "What did you film?" });
    const zone = screen.getByRole("region", { name: "One set" });
    const again = () => act(async () => void window.dispatchEvent(new Event("focus")));
    fireEvent.drop(zone, dropFolders("012", "013"));
    expect(screen.getByRole("alert")).toHaveTextContent("Drop one folder at a time.");
    fireEvent.drop(zone, dropFolders("master.wav"));
    expect(screen.getByRole("alert")).toHaveTextContent("That's a file. Drop the folder it's in.");
    engineLost.mockReturnValue(true);
    await again();
    fireEvent.drop(zone, dropFolders("012"));
    expect(createProject).not.toHaveBeenCalled();
    engineLost.mockReturnValue(false);
    await again();
    fireEvent.drop(zone, dropFolders("012"));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("012", undefined, false));
    vi.unstubAllGlobals();
  });

  it("an older project list that answers last doesn't bring back what was removed", async () => {
    let late!: (l: ProjectSummary[]) => void;
    listProjects.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValue([summary({ id: "b", name: "Kept" })]);
    renderHome();
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText("Kept")).toBeInTheDocument();
    await act(async () => late([summary({ id: "a", name: "Removed" }), summary({ id: "b", name: "Kept" })]));
    expect(screen.queryByText("Removed")).toBeNull();
  });

  it("a set folder picked on the welcome makes the project named after it and opens Import with it", async () => {
    listProjects.mockResolvedValue([]);
    vi.mocked(api.pick).mockResolvedValue({ paths: ["/Volumes/T7/#014 Rooftop"] });
    vi.mocked(api.createProject).mockResolvedValue({ id: "p9" } as never);
    renderHome();
    await userEvent.click(await screen.findByRole("button", { name: "Choose set folder…" }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith("#014 Rooftop", undefined, false));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("shows an error with Try again and what to do", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    listProjects.mockResolvedValueOnce([summary({ home: home() })]);
    renderHome();
    expect(await screen.findByRole("alert")).toHaveTextContent("Quit and reopen it");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("region", { name: "Warehouse set" })).toBeInTheDocument();
  });

  it("a load error from the engine says it plainly, never the engine's own text", async () => {
    listProjects.mockRejectedValueOnce(new ApiError(500, "internal", "Traceback: KeyError 'folder'"));
    renderHome();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load projects. Try again.");
    expect(alert).not.toHaveTextContent("Traceback");
  });

  it("refetches on window focus without blanking the list", async () => {
    listProjects.mockResolvedValue([summary({ offline: true, home: null })]);
    renderHome();
    await screen.findByText("Drive offline");
    listProjects.mockResolvedValue([summary({ offline: false, home: home() })]);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getAllByText(/Warehouse set/).length).toBeGreaterThan(0);
    expect(await screen.findByRole("region", { name: "Warehouse set" })).toBeInTheDocument();
  });

  it("disables New set and New event with the engine's state as its reason when the engine is lost", async () => {
    engineLost.mockReturnValue(true);
    listProjects.mockResolvedValue([summary({ home: home() })]);
    renderHome();
    const btn = await screen.findByRole("button", { name: /New set/ });
    expect(btn).toBeDisabled();
    expect(document.getElementById(btn.getAttribute("aria-describedby")!)).toHaveTextContent("BoothSync isn't responding");
    await userEvent.keyboard("n");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("ProjectsHome keyboard", () => {
  it("moves focus between open cards with the arrows; offline cards are skipped", async () => {
    listProjects.mockResolvedValue([
      summary({ id: "new", name: "Warehouse set", home: home({ modified_at: "2026-11-16T09:00:00Z" }) }),
      summary({ id: "off", name: "Rooftop", offline: true, sync_summary: null, created_at: "2026-11-10T09:00:00", home: null }),
      summary({ id: "old", name: "Basement", home: home({ modified_at: "2026-11-02T09:00:00Z" }) }),
    ]);
    renderHome();
    await screen.findByRole("region", { name: /projects/ });
    // the newest project's link is its Continue
    const card = (name: string) => screen.getByRole("link", { name: name === "Warehouse set" ? /^Continue to/ : name });
    await userEvent.keyboard("{ArrowRight}");
    expect(card("Warehouse set")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(card("Basement")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(card("Warehouse set")).toHaveFocus();
  });

  it("opens the focused project with Enter", async () => {
    listProjects.mockResolvedValue([summary({ id: "new", name: "Warehouse set", home: home({ stage: { key: "footage", label: "Add footage", tone: "muted", step: "import" } }) })]);
    renderHome();
    await screen.findByRole("region", { name: "Warehouse set" });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("opens the dialog with N, but not while typing", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    renderHome();
    await screen.findByRole("region", { name: "Warehouse set" });
    await userEvent.keyboard("n");
    const dialog = screen.getByRole("dialog");
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveAttribute("maxlength", "120");
    expect(name).toHaveFocus();
    await userEvent.keyboard("nn");
    expect(name).toHaveValue("nn");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });
});

describe("The new project dialog", () => {
  async function openDialog() {
    await screen.findByRole("heading", { name: "What did you film?" });
    await userEvent.click(screen.getByRole("button", { name: "Start an empty project" }));
    return screen.getByRole("dialog", { name: "What did you film?" });
  }

  it("shows where it's saved (short, full path on hover), then closes on Esc returning focus", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    const where = await within(dialog).findByText("~/BoothSync/projects");
    expect(where.closest(".new-project-where")).toHaveAttribute("title", expect.stringContaining("Put it on the drive with your footage."));
    expect(within(dialog).queryByText("Put it on the drive with your footage.")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Start an empty project" })).toHaveFocus();
  });

  it("the name has an example placeholder; Create is off until there's a name, with the reason on hover, no extra line", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    const name = within(dialog).getByLabelText("Name");
    expect(name).toHaveAttribute("placeholder", "Friday at Panorama Bar");
    expect(within(dialog).queryByText(/For example/)).toBeNull();
    const create = within(dialog).getByRole("button", { name: "Create set" });
    expect(create).toBeDisabled();
    expect(create).toHaveAttribute("title", "Give the project a name to create it.");
    expect(within(dialog).queryByText("Give the project a name to create it.")).toBeNull();
    await userEvent.type(name, "Friday");
    expect(create).toBeEnabled();
    expect(create).not.toHaveAttribute("title");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveClass("btn");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).not.toHaveClass("ghost");
  });

  it("a set folder with a very long name fills no more than a project's name can hold", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: [`/Volumes/T7/${"x".repeat(200)}`] });
    renderHome();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await waitFor(() => expect(within(dialog).getByLabelText("Name")).toHaveValue("x".repeat(120)));
  });

  it("the set folder first: choosing it names the project after it, and Create opens Import with it", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/SET 014"] });
    createProject.mockResolvedValue({ id: "new1" } as Project);
    renderHome();
    const dialog = await openDialog();
    expect(within(dialog).getByText("Drop the set folder here, or")).toBeInTheDocument();
    expect(within(dialog).getByText("Names the project after it")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    expect(await within(dialog).findByText("/Volumes/T7/SET 014")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("SET 014");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("SET 014", undefined, false));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("a typed name is kept when a set folder is chosen after it; Clear forgets the folder", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/SET 014"] });
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday");
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await within(dialog).findByText("/Volumes/T7/SET 014");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Friday");
    await userEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(within(dialog).queryByText("/Volumes/T7/SET 014")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Choose…" })).toBeInTheDocument();
  });

  it("Change picks where it's saved; Default goes back to the default folder", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/set"] });
    renderHome();
    const dialog = await openDialog();
    expect(within(dialog).queryByRole("button", { name: "Default" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
    expect(await within(dialog).findByText("/Volumes/set")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Default" }));
    expect(await within(dialog).findByText("~/BoothSync/projects")).toBeInTheDocument();
    expect(within(dialog).queryByText("/Volumes/set")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Default" })).toBeNull();
  });

  it("N starts with One set picked, E with A whole event; switching keeps the folder and the name", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/NYE"] });
    createProject.mockResolvedValue({ id: "new1" } as Project);
    renderHome();
    await screen.findByRole("region", { name: "Warehouse set" });
    await userEvent.keyboard("n");
    expect(screen.getByRole("radio", { name: "One set" })).toBeChecked();
    await userEvent.keyboard("{Escape}e");
    const dialog = screen.getByRole("dialog", { name: "What did you film?" });
    expect(within(dialog).getByRole("radio", { name: "A whole event" })).toBeChecked();
    expect(within(dialog).getByText("Drop the event folder here, or")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    await within(dialog).findByText("/Volumes/T7/NYE");
    await userEvent.click(within(dialog).getByRole("radio", { name: "One set" }));
    expect(within(dialog).getByText("/Volumes/T7/NYE")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("NYE");
    expect(within(dialog).getByRole("button", { name: "Create set" })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole("radio", { name: "A whole event" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create event" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("NYE", undefined, true));
  });

  it("New event in the rail opens the dialog on A whole event, and has the focus back after Esc", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    renderHome();
    await screen.findByRole("region", { name: "Warehouse set" });
    await userEvent.keyboard("e{Escape}");
    const button = screen.getByRole("button", { name: /New event/ });
    expect(button).toHaveFocus();
    await userEvent.click(button);
    expect(screen.getByRole("radio", { name: "A whole event" })).toBeChecked();
  });

  it("returns focus to the rail's New set button after N and Esc", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    renderHome();
    await screen.findByRole("region", { name: "Warehouse set" });
    await userEvent.keyboard("n{Escape}");
    expect(screen.getByRole("button", { name: /New set/ })).toHaveFocus();
  });

  it("shows a picker-busy state while Finder is open", async () => {
    listProjects.mockResolvedValue([]);
    let resolve!: (v: { paths: string[] }) => void;
    pick.mockReturnValue(new Promise((r) => (resolve = r)));
    renderHome();
    const dialog = await openDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
    const busy = within(dialog).getByRole("button", { name: "Choosing…" });
    expect(busy).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Choose…" })).toBeDisabled();
    expect(within(dialog).getByText("Finder picker is open. It may be behind this window.")).toBeInTheDocument();
    await act(async () => resolve({ paths: ["/Volumes/set"] }));
    expect(within(dialog).getByText("/Volumes/set")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Change" })).toBeEnabled();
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
    expect(screen.getByRole("dialog", { name: "What did you film?" })).toBeInTheDocument();
    await userEvent.click(dialog.parentElement!); // the scrim
    expect(screen.getByRole("dialog", { name: "What did you film?" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the project folder it will make is in the line's tooltip", async () => {
    listProjects.mockResolvedValue([]);
    renderHome();
    const dialog = await openDialog();
    const where = (await within(dialog).findByText("~/BoothSync/projects")).closest(".new-project-where")!;
    expect(where.getAttribute("title")).not.toMatch(/Project folder:/);
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday: set");
    expect(where).toHaveAttribute("title", expect.stringContaining("Project folder: /Users/dj/BoothSync/projects/Friday- set"));
  });

  it("the tooltip follows a picked save folder", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/Sets"] });
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday set");
    await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
    const shown = await within(dialog).findByText("/Volumes/T7/Sets");
    expect(shown.closest(".new-project-where")).toHaveAttribute("title", expect.stringContaining("Project folder: /Volumes/T7/Sets/Friday set"));
  });

  it("maps project_exists to plain copy", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "project_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "There's already a BoothSync project there. Choose another folder or name.",
    );
  });

  it("maps a folder_exists error to plain copy (9)", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockRejectedValue(new ApiError(409, "folder_exists", ""));
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("That folder already has a BoothSync project. Choose another.");
  });

  it("creates a project in a picked save folder and navigates to import", async () => {
    listProjects.mockResolvedValue([]);
    pick.mockResolvedValue({ paths: ["/Volumes/set"] });
    createProject.mockResolvedValue({ id: "new1" } as Project);
    renderHome();
    const dialog = await openDialog();
    await userEvent.type(within(dialog).getByLabelText("Name"), "Friday set");
    await userEvent.click(within(dialog).getByRole("button", { name: "Change" }));
    expect(await within(dialog).findByText("/Volumes/set")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Create set" }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith("Friday set", "/Volumes/set", false));
    expect(await screen.findByText(/import screen/)).toBeInTheDocument();
  });

  it("submits with Enter, shows Creating… and surfaces errors under the fields", async () => {
    listProjects.mockResolvedValue([]);
    let reject!: (e: Error) => void;
    createProject.mockReturnValue(new Promise((_, r) => (reject = r)));
    renderHome();
    const dialog = await openDialog();
    const create = within(dialog).getByRole("button", { name: "Create set" });
    expect(create).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Name"), "X{Enter}");
    expect(within(dialog).getByRole("button", { name: "Creating…" })).toBeDisabled();
    await act(async () => reject(new ApiError(500, "boom", "The disk is full.")));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("The disk is full.");
    expect(createProject).toHaveBeenCalledWith("X", undefined, false);
    expect(within(dialog).getByRole("button", { name: "Create set" })).toBeEnabled();
  });
});

describe("remove, locate and open a project folder", () => {
  const openFolder = vi.mocked(openProjectFolder);
  const remove = vi.mocked(removeProject);
  const gone = summary({ id: "b2", name: "Rooftop", offline: true, folder: "/Volumes/T7/Sets/011", sync_summary: null, home: null });

  function renderWithToasts() {
    return render(
      <MemoryRouter initialEntries={["/"]}>
        <ToastProvider>
          <Routes>
            <Route path="/" element={<ProjectsHome />} />
            <Route path="/p/:id/import" element={<div>import screen</div>} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
  }
  const asApp = () => {
    window.boothsync = { isApp: true, version: () => Promise.resolve("1.0.0"), pick: vi.fn(), pathForFile: () => "", notify: () => Promise.resolve() };
  };
  afterEach(() => {
    delete window.boothsync;
  });
  const menuOf = async (name: string) => {
    const card = await screen.findByText(name, { selector: ".card-name, .continue-name" });
    await userEvent.pointer({ keys: "[MouseRight]", target: card });
    return screen.getByRole("menu");
  };

  it("Remove from BoothSync… asks first, says the folder and footage stay, then forgets it with an Undo", async () => {
    listProjects.mockResolvedValue([summary({ home: home() }), summary({ id: "c3", name: "Other", home: home() })]);
    remove.mockResolvedValue({ ok: true, folder: "/Volumes/T7/Sets/012" });
    openFolder.mockResolvedValue({ id: "a1", name: "Warehouse set" } as Project);
    renderWithToasts();
    const item = within(await menuOf("Warehouse set")).getByRole("menuitem", { name: "Remove from BoothSync…" });
    expect(item).toHaveClass("danger-text");
    await userEvent.click(item);
    const dialog = screen.getByRole("dialog", { name: "Remove Warehouse set from BoothSync?" });
    expect(dialog).toHaveTextContent("Its folder and footage stay where they are. Any video it is saving stops.");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(remove).not.toHaveBeenCalled();
    listProjects.mockResolvedValue([summary({ id: "c3", name: "Other", home: home() })]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("a1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.queryByText("Warehouse set", { selector: ".card-name, .continue-name" })).toBeNull());
    expect(screen.getByText("Removed Warehouse set.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(openFolder).toHaveBeenCalledWith("/Volumes/T7/Sets/012"));
  });

  it("Cancel removes nothing; a failure stays in the dialog", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    remove.mockRejectedValue(new ApiError(500, "boom", ""));
    renderHome();
    await userEvent.click(within(await menuOf("Warehouse set")).getByRole("menuitem", { name: "Remove from BoothSync…" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    await userEvent.click(within(await menuOf("Warehouse set")).getByRole("menuitem", { name: "Remove from BoothSync…" }));
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't remove it. Try again.");
    expect(screen.getByRole("button", { name: "Remove" })).toBeEnabled();
  });

  it("Locate… is offered only when the project's folder is missing; in the app it opens Finder's picker", async () => {
    asApp();
    const mediaOff = summary({ id: "c3", name: "Cams unplugged", offline: true, home: null });
    listProjects.mockResolvedValue([gone, mediaOff]);
    pick.mockResolvedValue({ paths: ["/Volumes/T9/Sets/011"] });
    openFolder.mockResolvedValue({ id: "b2", name: "Rooftop" } as Project);
    renderWithToasts();
    expect(within(await menuOf("Cams unplugged")).queryByRole("menuitem", { name: "Locate…" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    listProjects.mockResolvedValue([{ ...gone, offline: false, folder: "/Volumes/T9/Sets/011" }]);
    await userEvent.click(within(await menuOf("Rooftop")).getByRole("menuitem", { name: "Locate…" }));
    await waitFor(() => expect(openFolder).toHaveBeenCalledWith("/Volumes/T9/Sets/011"));
    expect(pick).toHaveBeenCalledWith("folder");
    expect(await screen.findByText("Found Rooftop.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Rooftop", { selector: ".card-name" }).closest(".card")).not.toHaveClass("offline"));
  });

  it("a missing project's card has its own Locate… button; in a browser it asks for the folder's path", async () => {
    listProjects.mockResolvedValue([gone]);
    openFolder.mockRejectedValueOnce(new ApiError(400, "not_a_project", "That folder has no BoothSync project. Choose the folder with project.json in it."));
    openFolder.mockResolvedValue({ id: "b2", name: "Rooftop" } as Project);
    renderHome();
    const card = (await screen.findByText("Rooftop", { selector: ".card-name" })).closest(".card") as HTMLElement;
    // the card dims; its Locate… row stands apart from that (styles: .card.offline > :not(.card-locate))
    expect(within(card).getByRole("button", { name: "Locate…" }).closest(".card-locate")?.parentElement).toBe(card);
    await userEvent.click(within(card).getByRole("button", { name: "Locate…" }));
    const dialog = screen.getByRole("dialog", { name: "Locate Rooftop" });
    const locate = within(dialog).getByRole("button", { name: "Locate" });
    expect(locate).toBeDisabled();
    expect(dialog.querySelector("select")).toBeNull();
    await userEvent.type(within(dialog).getByLabelText("Project folder"), "'/Volumes/T9/My\\ Sets/011'");
    await userEvent.click(locate);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("That folder has no BoothSync project.");
    expect(openFolder).toHaveBeenCalledWith("/Volumes/T9/My Sets/011");
    await userEvent.click(within(dialog).getByRole("button", { name: "Locate" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pick).not.toHaveBeenCalled();
  });

  it("Open project… in the rail takes a project folder and opens the project", async () => {
    listProjects.mockResolvedValue([summary({ home: home() })]);
    openFolder.mockResolvedValue({ id: "z9", name: "Old set" } as Project);
    renderHome();
    const rail = await screen.findByRole("navigation", { name: "Projects home" });
    await userEvent.click(within(rail).getByRole("button", { name: "Open project…" }));
    const dialog = screen.getByRole("dialog", { name: "Open a project folder" });
    await userEvent.type(within(dialog).getByLabelText("Project folder"), "/Volumes/T7/Sets/009{Enter}");
    await waitFor(() => expect(openFolder).toHaveBeenCalledWith("/Volumes/T7/Sets/009"));
    expect(await screen.findByText("the project, at its next step")).toBeInTheDocument();
  });

  it("in the app a folder that isn't a project shows why, with the path to fix", async () => {
    asApp();
    listProjects.mockResolvedValue([summary({ home: home() })]);
    pick.mockResolvedValue({ paths: ["/Volumes/T7/Photos"] });
    openFolder.mockRejectedValue(new ApiError(400, "not_a_project", "That folder has no BoothSync project. Choose the folder with project.json in it."));
    renderHome();
    await userEvent.click(await screen.findByRole("button", { name: "Open project…" }));
    const dialog = await screen.findByRole("dialog", { name: "Open a project folder" });
    expect(within(dialog).getByRole("alert")).toHaveTextContent("That folder has no BoothSync project.");
    expect(within(dialog).getByLabelText("Project folder")).toHaveValue("/Volumes/T7/Photos");
    pick.mockResolvedValue({ paths: [] }); // cancelled: nothing changes
    await userEvent.click(within(dialog).getByRole("button", { name: "Choose…" }));
    expect(within(dialog).getByLabelText("Project folder")).toHaveValue("/Volumes/T7/Photos");
  });

  it("the welcome (no projects yet) can open a project folder too", async () => {
    listProjects.mockResolvedValue([]);
    openFolder.mockResolvedValue({ id: "z9", name: "Old set" } as Project);
    renderHome();
    await userEvent.click(await screen.findByRole("button", { name: "Open a project folder…" }));
    await userEvent.type(screen.getByLabelText("Project folder"), "/Sets/009{Enter}");
    expect(await screen.findByText("the project, at its next step")).toBeInTheDocument();
  });
});

describe("An event on the Projects home", () => {
  const at = (key: string, label: string, step: string, tone: "ok" | "review" | "muted" = "muted", modified_at = "2026-11-10T09:00:00Z") => home({ stage: { key, label, step, tone }, modified_at });
  const mark = (n: number, name: string, project_id: string | null) => ({ id: `m${n}`, name, start: n * 3600, end: n * 3600 + 3000, cameras: {}, project_id, folder: null });
  /** the night's own order is not the list's, nor the order its marks were saved in */
  const night = () => [
    summary({ id: "s3", name: "Closer", home: at("drops", "3 drops to check", "drops", "review") }),
    summary({ id: "ev", name: "New Year", home: at("sets", "4 sets made", "sets"), event: { sets: [mark(3, "Closer", "s3"), mark(0, "Opener", "s0"), mark(1, "Marisol", "s1"), mark(2, "Browny", "s2")] } }),
    summary({ id: "s0", name: "Opener", home: at("exported", "Exported", "export") }),
    summary({ id: "s1", name: "Marisol", home: at("drops", "2 drops to check", "drops", "review") }),
    summary({ id: "s2", name: "Browny", home: at("cut", "Ready to cut", "cuts", "ok") }),
  ];
  const other = summary({ id: "b", name: "Basement", home: home({ modified_at: "2026-11-01T09:00:00Z" }) });
  afterEach(() => localStorage.clear());

  it("is one card: its name, how many are exported, and a tile for each set in the order of the night with its stage", async () => {
    listProjects.mockResolvedValue([...night(), other]);
    renderHome();
    const card = within(await screen.findByRole("region", { name: "New Year" }));
    expect(card.getByText("4 sets · 1 exported")).toBeInTheDocument();
    expect(card.getByRole("link", { name: "Open event" })).toHaveAttribute("href", "/p/ev/sets");
    const tiles = ["Opener", "Marisol", "Browny", "Closer"].map((name) => card.getByRole("link", { name }));
    expect(tiles.map((t) => t.getAttribute("href"))).toEqual(["/p/s0/export", "/p/s1/drops", "/p/s2/cuts", "/p/s3/drops"]);
    expect(tiles.reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? b : document.body))).toBe(tiles[3]);
    expect(tiles[3]).toHaveAccessibleDescription("3 drops to check");
    // its sets are nowhere else, and there is one white button
    expect(within(screen.getByRole("region", { name: "Other projects" })).getAllByRole("link").map((l) => l.getAttribute("aria-label"))).toEqual(["Basement"]);
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("Continue opens the set that was open last, else the next one not exported", async () => {
    listProjects.mockResolvedValue(night());
    const first = renderHome();
    expect(await screen.findByRole("link", { name: "Continue Marisol, Drops" })).toHaveAttribute("href", "/p/s1/drops");
    first.unmount();
    localStorage.setItem("boothsync:night:ev", JSON.stringify("s2"));
    const second = renderHome();
    expect(await screen.findByRole("link", { name: "Continue Browny, Cuts" })).toBeInTheDocument();
    second.unmount();
    localStorage.setItem("boothsync:night:ev", JSON.stringify("s0")); // exported: on to the next
    renderHome();
    expect(await screen.findByRole("link", { name: "Continue Marisol, Drops" })).toBeInTheDocument();
  });

  it("a long set name leaves the button and stays on the tile", async () => {
    const name = "Marisol b2b Browny, the sunrise closing set on the roof";
    listProjects.mockResolvedValue(night().map((p) => (p.id === "s1" ? { ...p, name } : p)));
    renderHome();
    expect(await screen.findByText("Continue to Drops")).toBeInTheDocument();
    expect(screen.getByRole("link", { name })).toBeInTheDocument();
  });

  it("a set with no project, or off the list, is still on the card and leads to the Sets step", async () => {
    const list = night().filter((p) => p.id !== "s2");
    list.find((p) => p.id === "ev")!.event!.sets[0].project_id = null;
    listProjects.mockResolvedValue(list);
    renderHome();
    expect(await screen.findByRole("link", { name: "Browny" })).toHaveAccessibleDescription("Off the list");
    const closer = screen.getAllByRole("link", { name: "Closer" }).find((l) => l.getAttribute("href") === "/p/ev/sets")!;
    expect(closer).toHaveAccessibleDescription("No project yet");
  });

  it("once the event is off the list, its sets are ordinary projects", async () => {
    listProjects.mockResolvedValue(night().filter((p) => p.id !== "ev"));
    renderHome();
    await screen.findByRole("region", { name: "Other projects" });
    expect(screen.queryByRole("link", { name: "Open event" })).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(4 + 1); // and Settings
  });

  it("an event with no sets marked yet is a card like any other, with its own three steps", async () => {
    listProjects.mockResolvedValue([summary({ id: "ev", name: "New Year", home: at("footage", "Add footage", "import"), event: { sets: [] } })]);
    renderHome();
    const cont = within(await screen.findByRole("region", { name: "New Year" }));
    expect(within(cont.getByRole("list", { name: "Steps" })).getAllByRole("listitem")).toHaveLength(3);
  });

  it("Find looks at the sets' names too, and the arrows walk every card", async () => {
    listProjects.mockResolvedValue([...night(), other, ...["u", "v", "w", "x"].map((id) => summary({ id, name: `Shop ${id}`, home: home({ modified_at: "2026-10-01T09:00:00Z" }) }))]);
    renderHome();
    await screen.findByRole("region", { name: "New Year" });
    const links = [...document.querySelectorAll<HTMLElement>("a.project-link")];
    expect(links).toHaveLength(2 + 4 + 5);
    for (const l of links) {
      await userEvent.keyboard("{ArrowRight}");
      expect(l).toHaveFocus();
    }
    await userEvent.type(screen.getByRole("searchbox"), "brow");
    expect(screen.getByRole("region", { name: "New Year" })).toBeInTheDocument();
    expect(screen.queryByText("Basement")).toBeNull();
  });
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Camera, FolderPlan, Job, Project } from "../api/types";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { pick: vi.fn(), sortFolder: vi.fn(), setMaster: vi.fn(), addCamera: vi.fn(), importFiles: vi.fn(), addTrackFiles: vi.fn() },
  };
});

import { api } from "../api/client";
import SetFolderDrop from "./SetFolderDrop";

const a = vi.mocked(api);
const project = { id: "p1", master_audio: null, cameras: [] } as unknown as Project;

const plan: FolderPlan = {
  folder: "/Volumes/T7/SET 014",
  master: { path: "/Volumes/T7/SET 014/Master.wav", duration_s: 3490 },
  cameras: [
    { label: "GOPRO 1", device: "HERO13 Black", files: ["/v/GX010021.MP4", "/v/GX020021.MP4"], clips: 2, duration_s: 3662, include: true },
    { label: "Clips", device: "Camera", files: ["/v/Reel.mp4"], clips: 1, duration_s: 60, include: false },
  ],
  tracks: ["/t/a.wav", "/t/b.wav"],
  left_out: { long_audio: 1, unreadable: 0, over_limit: 0 },
};

beforeEach(() => {
  vi.resetAllMocks();
  a.pick.mockResolvedValue({ paths: ["/Volumes/T7/SET 014"] });
  a.sortFolder.mockResolvedValue(plan);
  a.setMaster.mockResolvedValue(project);
  a.addCamera.mockImplementation(async (_p, label) => ({ id: `c-${label}`, label }) as Camera);
  a.importFiles.mockResolvedValue({ id: "j" } as Job);
  a.addTrackFiles.mockResolvedValue({ id: "t" } as Job);
});

async function showPlan() {
  const changed = vi.fn(() => Promise.resolve());
  render(<SetFolderDrop project={project} readOnly={false} onChanged={changed} />);
  await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
  const region = await screen.findByRole("region", { name: /Found in “SET 014”/ });
  return { region: within(region), changed };
}

describe("SetFolderDrop", () => {
  it("says while its list is the one way forward: shown, then not once the import starts cleanly", async () => {
    const shown = vi.fn();
    const changed = vi.fn(() => Promise.resolve());
    render(<SetFolderDrop project={project} readOnly={false} onChanged={changed} onPlanShown={shown} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
    await screen.findByRole("region", { name: /Found in “SET 014”/ });
    expect(shown).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "Start import" }));
    await waitFor(() => expect(shown).toHaveBeenLastCalledWith(false));
  });

  it("a part that couldn't be added brings the manual parts back (they're added by hand)", async () => {
    a.importFiles.mockRejectedValueOnce(new Error("boom"));
    const shown = vi.fn();
    render(<SetFolderDrop project={project} readOnly={false} onChanged={vi.fn(() => Promise.resolve())} onPlanShown={shown} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
    await screen.findByRole("region", { name: /Found in “SET 014”/ });
    await userEvent.click(screen.getByRole("button", { name: "Start import" }));
    await screen.findByRole("alert");
    expect(shown).toHaveBeenLastCalledWith(false);
  });

  it("asks for the whole set folder", () => {
    render(<SetFolderDrop project={project} readOnly={false} onChanged={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Drop the whole set folder" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choose set folder…" })).toHaveClass("primary");
  });

  it("lists what it found, finished videos unticked, and what it left out", async () => {
    const { region } = await showPlan();
    expect(a.sortFolder).toHaveBeenCalledWith("p1", "/Volumes/T7/SET 014");
    expect(region.getByRole("checkbox", { name: /Master Master\.wav/ })).toBeChecked();
    expect(region.getByRole("checkbox", { name: /Camera GOPRO 1 HERO13 Black · 2 clips/ })).toBeChecked();
    expect(region.getByRole("checkbox", { name: /Camera Clips .*looks like finished videos/ })).not.toBeChecked();
    expect(region.getByRole("checkbox", { name: /Tracks 2 track files/ })).toBeChecked();
    expect(region.getByText(/1 long audio file left out/)).toBeInTheDocument();
  });

  it("names the folders it skipped, and why, in one line", async () => {
    a.sortFolder.mockResolvedValue({ ...plan, skipped: [{ folder: "#013 Clips", reason: "empty" }, { folder: "Notes", reason: "no audio or video" }] });
    const { region } = await showPlan();
    expect(region.getByText("Skipped: #013 Clips (empty), Notes (no audio or video)")).toBeInTheDocument();
  });

  it("starts the import: the master first, then each ticked camera with its files, then the tracks", async () => {
    const { region, changed } = await showPlan();
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(a.setMaster).toHaveBeenCalledWith("p1", plan.master!.path);
    expect(a.addCamera).toHaveBeenCalledTimes(1);
    expect(a.addCamera).toHaveBeenCalledWith("p1", "GOPRO 1");
    expect(a.importFiles).toHaveBeenCalledWith("p1", "c-GOPRO 1", plan.cameras[0].files);
    expect(a.addTrackFiles).toHaveBeenCalledWith("p1", plan.tracks);
    expect(a.setMaster.mock.invocationCallOrder[0]).toBeLessThan(a.addCamera.mock.invocationCallOrder[0]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says what couldn't be added and keeps the list", async () => {
    a.importFiles.mockRejectedValueOnce(new Error("boom"));
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add GOPRO 1. Add it by hand below.");
    expect(screen.getByRole("button", { name: "Start import" })).toBeInTheDocument();
  });

  it("disables Start import with nothing ticked", async () => {
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("checkbox", { name: /Master/ }));
    await userEvent.click(region.getByRole("checkbox", { name: /GOPRO 1/ }));
    await userEvent.click(region.getByRole("checkbox", { name: /Tracks/ }));
    expect(region.getByRole("button", { name: "Start import" })).toBeDisabled();
  });

  it("in a browser, a dropped folder asks to choose it instead", () => {
    render(<SetFolderDrop project={project} readOnly={false} onChanged={vi.fn()} />);
    const zone = screen.getByRole("heading", { name: "Drop the whole set folder" }).parentElement!;
    fireEvent.drop(zone, { dataTransfer: { files: [new File([""], "SET 014")] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Choose the folder instead.");
    expect(a.sortFolder).not.toHaveBeenCalled();
  });

  it("a set folder from New project is sorted straight away, never imported until Start import", async () => {
    render(<SetFolderDrop project={project} readOnly={false} onChanged={vi.fn()} initialFolder="/Volumes/T7/SET 014" />);
    expect(await screen.findByRole("region", { name: /Found in “SET 014”/ })).toBeInTheDocument();
    expect(a.sortFolder).toHaveBeenCalledTimes(1);
    expect(a.sortFolder).toHaveBeenCalledWith("p1", "/Volumes/T7/SET 014");
    expect(a.pick).not.toHaveBeenCalled();
    expect(a.setMaster).not.toHaveBeenCalled();
    expect(a.importFiles).not.toHaveBeenCalled();
  });
});

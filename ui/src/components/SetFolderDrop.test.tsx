import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Camera, FolderPlan, Job, Project } from "../api/types";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { pick: vi.fn(), sortFolder: vi.fn(), setMaster: vi.fn(), addCamera: vi.fn(), importFiles: vi.fn(), addTrackFiles: vi.fn(), addSounds: vi.fn(), deleteCamera: vi.fn(), putBack: vi.fn(), deleteRecording: vi.fn() },
  };
});

import { api } from "../api/client";
import { SettingStepsContext } from "../lib/settingSteps";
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
  it("lists long sound files as room sound, and adds them together after the music so parts join", async () => {
    a.sortFolder.mockResolvedValue({ ...plan, rooms: [{ label: "ZOOM0001", files: ["/v/ZOOM0001.WAV", "/v/ZOOM0002.WAV"], duration_s: 3600 }] });
    a.addSounds.mockResolvedValue({ project, music: false, rooms: ["h5"], unreadable: [], added: ["z1"] });
    const { region } = await showPlan();
    expect(region.getByRole("checkbox", { name: /ZOOM0001/ })).toBeChecked();
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    await waitFor(() => expect(a.addSounds).toHaveBeenCalledTimes(1));
    expect(a.addSounds).toHaveBeenCalledWith("p1", ["/v/ZOOM0001.WAV", "/v/ZOOM0002.WAV"]);
    expect(a.setMaster.mock.invocationCallOrder[0]).toBeLessThan(a.addSounds.mock.invocationCallOrder[0]);
  });

  it("a recorder's take is one row, added with all its files; a single file says only its length", async () => {
    const take = ["Mic", "Tr1_2", "TrLR"].map((t) => `/a/122326_163110_${t}.WAV`);
    a.sortFolder.mockResolvedValue({ ...plan, rooms: [{ label: "122326_163110", files: take, duration_s: 2745 }, { label: "ZOOM0001.WAV", files: ["/a/ZOOM0001.WAV"], duration_s: 60 }] });
    a.addSounds.mockResolvedValue({ project, music: false, rooms: ["h5"], unreadable: [], added: ["z1"] });
    const { region } = await showPlan();
    const rows = region.getAllByRole("checkbox", { name: /Room sound/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAccessibleName("Room sound 122326_163110 3 files · 45:45");
    expect(rows[1]).toHaveAccessibleName("Room sound ZOOM0001.WAV 1:00");
    expect(region.getByText("122326_163110")).toHaveAttribute("title", "122326_163110_Mic.WAV, 122326_163110_Tr1_2.WAV, 122326_163110_TrLR.WAV");
    await userEvent.click(rows[1]);
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    await waitFor(() => expect(a.addSounds).toHaveBeenCalledWith("p1", take));
  });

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
    expect(region.getByRole("checkbox", { name: /Music Master\.wav/ })).toBeChecked();
    expect(region.getByRole("checkbox", { name: /Camera GOPRO 1 HERO13 Black · 2 clips/ })).toBeChecked();
    expect(region.getByRole("checkbox", { name: /Camera Clips .*looks like finished videos/ })).not.toBeChecked();
    expect(region.getByRole("checkbox", { name: /Tracks 2 track files/ })).toBeChecked();
    // one short line; the full list is its tooltip and for screen readers
    expect(region.getByText("1 long audio file left out")).toHaveAttribute("aria-hidden", "true");
    expect(region.getByText("1 long audio file left out.")).toHaveClass("sr-only");
  });

  it("names the folders it skipped, and why, in one line", async () => {
    a.sortFolder.mockResolvedValue({ ...plan, skipped: [{ folder: "#013 Clips", reason: "empty" }, { folder: "Notes", reason: "no audio or video" }] });
    const { region } = await showPlan();
    // one fact on screen, the rest counted; the folders and why are the line's tooltip and for screen readers
    const line = region.getByText("1 long audio file left out · +1 more");
    expect(line.parentElement).toHaveAttribute("title", "1 long audio file left out. Skipped: #013 Clips (empty), Notes (no audio or video)");
    expect(region.getByText("1 long audio file left out. Skipped: #013 Clips (empty), Notes (no audio or video)")).toHaveClass("sr-only");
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
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add GOPRO 1. Try again, or add it by hand below.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("Try again after a camera failed adds only what is missing: no camera twice, the made one reused", async () => {
    const two: FolderPlan = { ...plan, cameras: [plan.cameras[0], { ...plan.cameras[1], label: "GOPRO 2", include: true }] };
    a.sortFolder.mockResolvedValue(two);
    // GOPRO 2 is made, but its files don't start
    a.importFiles.mockImplementation(async (_p, id) => {
      if (id === "c-GOPRO 2") throw new Error("boom");
      return { id: "j" } as Job;
    });
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add GOPRO 2.");
    // what went in is ticked off and can't be sent again
    expect(region.getByRole("checkbox", { name: /Music Master\.wav.*Added/ })).toBeDisabled();
    expect(region.getByRole("checkbox", { name: /Camera GOPRO 1 .*Added/ })).toBeDisabled();
    expect(region.getByRole("checkbox", { name: /Camera GOPRO 2/ })).toBeEnabled();
    expect(region.getByRole("checkbox", { name: /Tracks 2 track files.*Added/ })).toBeDisabled();
    a.importFiles.mockResolvedValue({ id: "j2" } as Job);
    await userEvent.click(region.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Found in/ })).toBeNull());
    // each camera made once; the master and the tracks sent once
    expect(a.addCamera.mock.calls.map((c) => c[1])).toEqual(["GOPRO 1", "GOPRO 2"]);
    expect(a.importFiles.mock.calls.map((c) => c[1])).toEqual(["c-GOPRO 1", "c-GOPRO 2", "c-GOPRO 2"]);
    expect(a.setMaster).toHaveBeenCalledTimes(1);
    expect(a.addTrackFiles).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says while a list is up, also after a part failed, so the screen keeps it for Try again", async () => {
    a.importFiles.mockRejectedValueOnce(new Error("boom"));
    const open = vi.fn();
    render(<SetFolderDrop project={project} readOnly={false} onChanged={vi.fn(() => Promise.resolve())} onOpen={open} />);
    await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
    await screen.findByRole("region", { name: /Found in “SET 014”/ });
    expect(open).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("button", { name: "Start import" }));
    await screen.findByRole("alert");
    expect(open).toHaveBeenLastCalledWith(true);
  });

  it("disables Start import with nothing ticked", async () => {
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("checkbox", { name: /Master/ }));
    await userEvent.click(region.getByRole("checkbox", { name: /GOPRO 1/ }));
    await userEvent.click(region.getByRole("checkbox", { name: /Tracks/ }));
    expect(region.getByRole("button", { name: "Start import" })).toBeDisabled();
  });

  it("camera files dropped without their folder are sorted by themselves", async () => {
    vi.stubGlobal("boothsync", { isApp: true, pathForFile: (f: File) => `/card/${f.name}` });
    render(<SetFolderDrop project={project} readOnly={false} onChanged={() => Promise.resolve()} onSounds={vi.fn()} />);
    const zone = screen.getByText("Drop the whole set folder").closest(".set-drop-zone")!;
    fireEvent.drop(zone, { dataTransfer: { files: [new File([""], "GX01.MP4"), new File([""], "GX02.MP4")] } });
    await waitFor(() => expect(a.sortFolder).toHaveBeenCalledWith("p1", "/card/GX01.MP4", ["/card/GX01.MP4", "/card/GX02.MP4"]));
    vi.unstubAllGlobals();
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

  const withRoom = { ...plan, rooms: [{ label: "ZOOM0001", files: ["/v/ZOOM0001.WAV"], duration_s: 3600 }] };

  it("without the music, room sound and track files can't come in: their rows say so", async () => {
    a.sortFolder.mockResolvedValue(withRoom);
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("checkbox", { name: /Music Master/ }));
    const room = region.getByRole("checkbox", { name: /ZOOM0001/ });
    const tracks = region.getByRole("checkbox", { name: /track files/ });
    for (const row of [room, tracks]) {
      expect(row).toBeDisabled();
      expect(row).not.toBeChecked();
      expect(row).toHaveAccessibleName(/Needs the music/);
    }
    await userEvent.click(region.getByRole("checkbox", { name: /Music Master/ }));
    expect(room).toBeChecked();
    expect(tracks).toBeChecked();
  });

  it("the music failing takes the room sound and tracks with it, and the message names all three; Try again adds them", async () => {
    a.sortFolder.mockResolvedValue(withRoom);
    a.addSounds.mockResolvedValue({ project, music: false, rooms: ["h5"], unreadable: [], added: ["z1"] });
    a.setMaster.mockRejectedValueOnce(new Error("boom"));
    const { region } = await showPlan();
    await userEvent.click(region.getByRole("button", { name: "Start import" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't add the music, the room sound, the track files. Try again, or add them by hand below.");
    expect(a.addTrackFiles).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.addTrackFiles).toHaveBeenCalledTimes(1));
    expect(a.addSounds).toHaveBeenCalledTimes(1);
  });

  it("nothing is taken from a drop while it can't be changed or another folder is being read", async () => {
    vi.stubGlobal("boothsync", { isApp: true, pathForFile: (f: File) => `/sets/${f.name}` });
    let first!: (p: FolderPlan) => void;
    a.sortFolder.mockReturnValueOnce(new Promise((r) => (first = r)));
    const at = (readOnly: boolean) => <SetFolderDrop project={project} readOnly={readOnly} onChanged={() => Promise.resolve()} />;
    const { rerender, container } = render(at(true));
    const zone = () => container.querySelector(".set-drop-zone")!;
    const dropIt = (name: string) => fireEvent.drop(zone(), { dataTransfer: { files: [new File([""], name)] } });
    dropIt("012");
    expect(a.sortFolder).not.toHaveBeenCalled();
    rerender(at(false));
    dropIt("012");
    dropIt("013");
    expect(a.sortFolder).toHaveBeenCalledTimes(1);
    first({ ...plan, folder: "/sets/012" });
    expect(await screen.findByRole("region", { name: /Found in “012”/ })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("the cameras are one step to take back, the room sound another; the music stays", async () => {
    a.sortFolder.mockResolvedValue({ ...plan, rooms: [{ label: "ZOOM0001", files: ["/v/ZOOM0001.WAV"], duration_s: 3600 }] });
    a.addSounds.mockResolvedValue({ project, music: false, rooms: ["h5"], unreadable: [], added: ["z1"] });
    a.addCamera.mockResolvedValue({ id: "c1", label: "GOPRO 1", role: "other", motion: "fixed", zoom: null, recordings: [] } as never);
    const landed: { label: string; undo: () => Promise<boolean>; redo: () => Promise<boolean> }[] = [];
    const steps = { save: vi.fn(), change: vi.fn(async (label: string, run: () => Promise<{ undo: () => Promise<boolean>; redo: () => Promise<boolean> } | null>) => {
      const l = await run();
      if (l) landed.push({ label, ...l });
      return l !== null;
    }) };
    render(<SettingStepsContext.Provider value={steps}><SetFolderDrop project={project} readOnly={false} onChanged={vi.fn(() => Promise.resolve())} /></SettingStepsContext.Provider>);
    await userEvent.click(screen.getByRole("button", { name: "Choose set folder…" }));
    await screen.findByRole("region", { name: /Found in “SET 014”/ });
    await userEvent.click(screen.getByRole("button", { name: "Start import" }));
    await waitFor(() => expect(landed.map((l) => l.label)).toEqual(["Add GOPRO 1", "Add room sound"]));
    const out = { recs: ["r1"], at: 0 };
    a.deleteCamera.mockResolvedValue({ ok: true, removed: out });
    await landed[0].undo();
    expect(a.deleteCamera).toHaveBeenCalledWith("p1", "c1");
    await landed[0].redo();
    expect(a.putBack).toHaveBeenCalledWith("p1", [out]);
    expect(a.importFiles).toHaveBeenCalledTimes(1);
    // taken back before its files were in: they are read again
    a.deleteCamera.mockResolvedValue({ ok: true, removed: { recs: [], at: 0 } });
    await landed[0].undo();
    await landed[0].redo();
    expect(a.importFiles).toHaveBeenCalledTimes(2);
    // and when that fails, another redo sends them, without putting the camera back twice
    await landed[0].undo();
    a.putBack.mockClear();
    a.importFiles.mockRejectedValueOnce(new Error("away"));
    await expect(landed[0].redo()).rejects.toThrow("away");
    await landed[0].redo();
    expect(a.putBack).toHaveBeenCalledTimes(1);
    expect(a.importFiles).toHaveBeenCalledTimes(4);
  });
});

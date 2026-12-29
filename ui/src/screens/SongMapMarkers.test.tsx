import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, Project } from "../api/types";
import { ready } from "../test/analysisFixtures";
import { media, project, seeStepTours } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api, getEdit: vi.fn(), getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), reanalyze: vi.fn(),
      patchOverrides: vi.fn(), deleteStems: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, subscribe } from "../api/client";
import { quiet } from "../test/quiet";
import App from "../App";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
void emit;
const TRACK_W = 1000;

/** Master 2000 s over 1000 px: 1 px = 2 s. Sections: intro 10–300, build 300–410, drop 410–600, groove 600–900, mix 900–1100, groove 1100–1990. */
const withMaster = (over: Partial<Project> = {}) => project({ master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 }, ...over });

function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/cuts"]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  seeStepTours();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(withMaster());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockReturnValue(new Promise(() => {}));
  a.patchOverrides.mockResolvedValue(ready());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const strip = () => screen.getByRole("group", { name: /^Song map/ });
const parts = () => screen.getByTestId("parts-row");
const songsRow = () => screen.getByTestId("songs-row");
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });
const loaded = async () => {
  await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
};
const drag = (row: HTMLElement, from: number, to: number, init: { altKey?: boolean } = {}) => {
  fireEvent.pointerDown(row, { clientX: from, pointerId: 1, button: 0, ...init });
  fireEvent.pointerMove(window, { clientX: to, pointerId: 1, ...init });
  fireEvent.pointerUp(window, { clientX: to, pointerId: 1, ...init });
};
const lastOps = () => a.patchOverrides.mock.calls.at(-1)?.[1];

describe("Song map markers: section edges", () => {
  it("a section edge has a named grip; dragging it sends move_part_edge on the bar line", async () => {
    renderScreen();
    await loaded();
    expect(within(parts()).getByRole("button", { name: /^Edge between Intro and Build, .*\. Drag to move\.$/ })).toBeInTheDocument();
    // the edge where a drop starts its drop section has no grip of its own: the drop drags it
    expect(within(parts()).queryByRole("button", { name: /^Edge between Build and Drop/ })).toBeNull();
    fireEvent.pointerDown(parts(), { clientX: 150, pointerId: 1, button: 0 }); // the edge at 300 s
    fireEvent.pointerMove(window, { clientX: 160.3, pointerId: 1 }); // 320.6 s -> bar line 320
    const readout = await within(strip()).findByRole("status");
    expect(readout).toHaveTextContent("Bar 156");
    expect(readout).toHaveTextContent("10 bars later");
    expect(parts().querySelector(".drag-origin")).not.toBeNull();
    fireEvent.pointerUp(window, { clientX: 160.3, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_part_edge", t: 300, to: 320 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("holding ⌥ while dragging snaps to any beat", async () => {
    renderScreen();
    await loaded();
    drag(parts(), 150, 160.3, { altKey: true }); // 320.6 s -> beat 320.5
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_part_edge", t: 300, to: 320.5 }]));
  });

  it("an edge cannot pass the far end of either section", async () => {
    renderScreen();
    await loaded();
    drag(parts(), 150, 260); // 520 s: past the build's end (410)
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalled());
    const op = lastOps()?.[0] as { op: string; to: number };
    expect(op.op).toBe("move_part_edge");
    expect(op.to).toBeLessThan(410);
  });

  it("a focused edge grip moves a bar with ← →, a beat with ⌥, and the playhead stays", async () => {
    renderScreen();
    await loaded();
    const grip = within(parts()).getByRole("button", { name: /^Edge between Intro and Build/ });
    grip.focus();
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_part_edge", t: 300, to: 302 }]));
    fireEvent.keyDown(within(parts()).getByRole("button", { name: /^Edge between Intro and Build/ }), { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(lastOps()).toEqual([{ op: "move_part_edge", t: 300, to: 299.5 }]);
    expect(Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"))).toBe(10); // where it opened: the music's start
  });
});

describe("Song map markers: section menu and delete", () => {
  it("right-click a section: Type… shows the kinds as tiles and one sets its kind", async () => {
    renderScreen();
    await loaded();
    fireEvent.contextMenu(parts(), { clientX: 175, clientY: 10 }); // the build, 300..410
    const menu = await screen.findByRole("menu", { name: "Song map item" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Type…" }));
    const tiles = screen.getByRole("group", { name: "Section type" });
    expect(screen.queryByRole("menu", { name: "Song map item" })).toBeNull();
    const build = within(tiles).getByRole("button", { name: "Build" });
    expect(build).toHaveAttribute("aria-pressed", "true");
    expect(build).toHaveFocus();
    expect(within(tiles).getByRole("button", { name: "Groove" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(tiles).getByRole("button", { name: "Groove" }));
    expect(screen.queryByRole("group", { name: "Section type" })).toBeNull();
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "set_part_kind", t: 355, kind: "groove" }]));
  });

  it("right-click a section: Split here splits on the bar line at the pointer; Delete section deletes it", async () => {
    renderScreen();
    await loaded();
    fireEvent.contextMenu(parts(), { clientX: 175.3, clientY: 10 }); // 350.6 s
    fireEvent.click(await screen.findByRole("menuitem", { name: "Split here" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "split_part", t: 350 }]));
    fireEvent.contextMenu(parts(), { clientX: 175, clientY: 10 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete section" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "delete_part", t: 355 }]));
  });

  it("⌫ deletes the selected section, song or drop", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 175, pointerId: 1, button: 0 }); // the build
    fireEvent.pointerCancel(window, { pointerId: 1 }); // let go: the keys wait while a press is down
    await waitFor(() => expect(parts().querySelector('.part[aria-current="true"]')).not.toBeNull());
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "delete_part", t: 355 }]));
    fireEvent.pointerDown(songsRow(), { clientX: 700, pointerId: 1, button: 0 }); // Song 2
    fireEvent.pointerCancel(window, { pointerId: 1 });
    await waitFor(() => expect(songsRow().querySelector('.song[aria-current="true"]')).not.toBeNull());
    key("Delete", { code: "Delete" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "merge_songs", t: 1000 }])); // joins Song 1
    fireEvent.click(within(parts()).getByRole("button", { name: /^Drop 2, Song 1/ }));
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
  });
});

describe("Song map markers: songs and the music's edges", () => {
  it("a selected song gets a floating bar: Rename, Split here, Delete song", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(songsRow(), { clientX: 200, pointerId: 1, button: 0 }); // Song 1
    const bar = await screen.findByRole("toolbar", { name: "Song 1 actions" });
    expect(within(bar).getByRole("button", { name: "Rename" })).toBeEnabled();
    expect(within(bar).getByRole("button", { name: "Split here" })).toBeInTheDocument();
    // the first song joins the next
    fireEvent.click(within(bar).getByRole("button", { name: "Delete song" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "merge_songs", t: 1000 }]));
  });

  it("a selected song shows grips on its edges; dragging its right edge moves the next song's start", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    await waitFor(() => expect(songsRow().querySelector(".song-boundary.grip-on")).not.toBeNull());
    expect(within(songsRow()).getByRole("button", { name: /^Music starts/ })).toHaveClass("grip-on");
    drag(songsRow(), 500, 520); // the right edge, 1000 s -> 1040 s
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "merge_songs", t: 1000 }, { op: "split_song", t: 1040 }]));
  });

  it("dragging the Music starts grip sends set_music_start; the last song's right edge is Music ends", async () => {
    renderScreen();
    await loaded();
    expect(within(songsRow()).getByRole("button", { name: /^Music starts, .*\. Drag to move\.$/ })).toBeInTheDocument();
    drag(songsRow(), 5, 15.3); // 10 s -> 30.6 s -> bar line 30
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "set_music_start", t: 30 }]));
    drag(songsRow(), 995, 980); // 1990 s -> 1960 s
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "set_music_end", t: 1960 }]));
  });

  it("the music can start before the first beat (a quiet intro has none): off the grid, a tenth of a second", async () => {
    renderScreen();
    await loaded();
    drag(songsRow(), 5, 0.65); // 1.3 s, before the first beat at 10 s
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "set_music_start", t: 1.3 }]));
  });
});

describe("Song map markers: closing a picked song's panel", () => {
  const pickSong = async (path: string) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    return screen.findByRole("region", { name: "Song map details" });
  };
  const gone = () => waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());

  it.each(["cuts", "motion", "export", "colour"])("on %s it has a Close button, and Esc closes it too", async (step) => {
    const panel = await pickSong(`/p/p1/${step}`);
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    await gone();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    await screen.findByRole("region", { name: "Song map details" });
    key("Escape");
    await gone();
  });

  it("on Drops it goes back to the drops, so there is no second way to close it", async () => {
    const panel = await pickSong("/p/p1/drops");
    expect(within(panel).getByRole("button", { name: "Back to Drops" })).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Close" })).toBeNull();
    const tip = screen.queryByRole("button", { name: "Skip tour" }); // a first visit's tip: Esc is its own first
    if (tip) fireEvent.click(tip);
    key("Escape");
    await gone();
  });

  it("the floating bar stays off the steps that dim the song rows: it can't be read there", async () => {
    await pickSong("/p/p1/export");
    expect(screen.queryByRole("toolbar", { name: "Song 1 actions" })).toBeNull();
  });
});

describe("Song map markers: what floats stays on the timeline", () => {
  // jsdom lays nothing out: the columns either side of the float are what keeps it inside
  it("the song's bar shares out the room either side of it, however near an end the song is", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    const line = (await screen.findByRole("toolbar", { name: "Song 1 actions" })).parentElement!;
    expect(line).toHaveClass("float-line");
    expect(line.style.gridTemplateColumns).toBe("minmax(0px, 252.5fr) auto minmax(0px, 747.5fr)");
  });

  it("so does a drag's readout", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    expect((await within(strip()).findByRole("status")).parentElement).toHaveClass("float-line");
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    await quiet();
  });
});

describe("Song map markers: read-only", () => {
  it("an out-of-date map has no grips and nothing drags", async () => {
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale", current: false, job_id: "a2", progress: 0.4 });
    renderScreen();
    await loaded();
    expect(within(parts()).queryAllByRole("button", { name: /^Edge between/ })).toHaveLength(0);
    expect(within(songsRow()).queryByRole("button", { name: /^Music starts/ })).toBeNull();
    expect(songsRow().querySelector(".music-edge.start")).not.toBeNull(); // the line stays
    drag(parts(), 150, 170);
    drag(songsRow(), 5, 20);
    expect(within(strip()).queryByRole("status")).toBeNull();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    expect(screen.queryByRole("toolbar", { name: "Song 1 actions" })).toBeNull();
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

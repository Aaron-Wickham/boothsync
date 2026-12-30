import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisView, EngineEvent, Project } from "../api/types";
import { analysisData, drop, ready, song, steadyGrid } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
import { cam, job, media, project, rec, seeStepTours, sync } from "../test/fixtures";
import { toggleView } from "../test/viewMenu";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), getEdit: vi.fn(), reanalyze: vi.fn(), patchOverrides: vi.fn() },
    subscribe: vi.fn(),
  };
});

import { api, subscribe } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
const TRACK_W = 1000;

/** Master 2000 s over 1000 px: 1 px = 2 s. */
const withMaster = (over: Partial<Project> = {}) => project({ master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 }, ...over });

/** Cuts: the song map's details panel and the Edit panel (Drops has its own panel since Phase 4a, DropsPanel.test). */
function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/cuts"]}>
      <App />
    </MemoryRouter>,
  );
}

/** The song map summary: on Drops, opened with Song map summary (on Cuts, Motion and Clips the song map's panel
 * shows only while something on it is picked, or while the analysis needs attention). */
async function renderSummary() {
  render(
    <MemoryRouter initialEntries={["/p/p1/drops"]}>
      <App />
    </MemoryRouter>,
  );
  // a plain button while it is the panel's one rare action; in the ⋯ menu once there are more
  const opener = await screen.findByRole("button", { name: /^(Song map summary|Drops actions)$/ });
  fireEvent.click(opener);
  if (opener.getAttribute("aria-haspopup") === "menu") fireEvent.click(await screen.findByRole("menuitem", { name: "Song map summary" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  seeStepTours(); // the Cuts, Motion and Clips tours hold the keys while open (TimelineScreen.test)
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(withMaster());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockReturnValue(new Promise(() => {})); // the edit is not under test here: it never answers
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const strip = () => screen.getByRole("group", { name: /^Song map/ });
const side = () => screen.getByRole("region", { name: "Song map details" });
const head = () => screen.getByTestId("song-map-head");
const parts = () => screen.getByTestId("parts-row");
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const sideTitle = () => within(side()).getByRole("heading", { level: 2 });
/** The value of a `.facts` term in the side panel. */
const fact = (term: string) => within(side()).getByText(term, { selector: "dt" }).nextElementSibling?.textContent;
const stripReady = () => screen.findByRole("group", { name: /^Song map/ });
const loaded = async () => {
  await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
};

/** View › Possible drops and Beat warnings are off by default (Phase 4a): turn both on. */
const showMarks = () => {
  toggleView(/^Possible drops/);
  toggleView("Beat warnings");
};

describe("Song map: layout and drawing", () => {
  it("asks for the analysis on mount and draws songs with BPM", async () => {
    renderScreen();
    await loaded();
    expect(a.getAnalysis).toHaveBeenCalledWith("p1");
    expect(within(strip()).getByRole("button", { name: "Song 1, 120.0 BPM, 0:10.0 to 16:40.0." })).toHaveClass("song");
    expect(within(strip()).getByRole("button", { name: "Song 2, 121.0 to 123.0 BPM, 16:40.0 to 33:10.0." })).toBeInTheDocument();
    expect(within(strip()).getByRole("button", { name: "Song boundary between Song 1 and Song 2, bar 496." })).toBeInTheDocument();
  });

  it("puts the heads beside the strip: Songs, Sections, and how many drops", async () => {
    renderScreen();
    await loaded();
    expect(head()).toHaveTextContent("Songs2");
    expect(head()).toHaveTextContent("Sections");
    expect(head()).toHaveTextContent(/\d+ drops/);
  });

  it("no songs, no sections: each row says so in one line", async () => {
    a.getAnalysis.mockResolvedValue(ready({ songs: [], parts: [], drops: [] }));
    renderScreen();
    await stripReady();
    expect(await within(strip()).findByText("No songs found")).toBeInTheDocument();
    expect(within(strip()).getByText("No sections found")).toBeInTheDocument();
  });

  it("with nothing left to check the head shows the drop count", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(410, { confirmed: true })] }));
    renderScreen();
    await loaded();
    expect(head()).toHaveTextContent("1 drop");
    expect(head()).not.toHaveTextContent("to check");
  });

  it("draws parts with their kind words and an accessible name per part", async () => {
    renderScreen();
    await loaded();
    const build = within(parts()).getByRole("button", { name: "Build, Song 1, bars 146 to 200." });
    expect(build).toHaveClass("part", "build");
    expect(build).toHaveTextContent("Build");
    expect(within(parts()).getByRole("button", { name: /^Mix, Song 2/ })).toHaveTextContent("Mix");
    expect(within(parts()).getByRole("button", { name: /^Drop, Song 1/ })).toHaveClass("part", "drop");
  });

  it("draws visible drops, flags the ones that need a check, and draws possible drops hollow", async () => {
    renderScreen();
    await loaded();
    showMarks();
    const d1 = within(parts()).getByRole("button", { name: "Drop 1, Song 1, bar 201, 6:50.0, kick and bass come back." });
    expect(d1).toHaveClass("drop-flag");
    expect(d1).not.toHaveClass("possible");
    expect(d1.querySelector(".drop-check")).toBeNull();
    const d2 = within(parts()).getByRole("button", { name: "Drop 2, Song 1, bar 401, 13:30.0, kick and bass come back. Needs a check: time not confirmed." });
    const tri = d2.querySelector(".drop-check");
    expect(tri).not.toBeNull();
    expect(tri).toHaveAttribute("aria-hidden", "true");
    expect(within(parts()).getByRole("button", { name: "Possible drop, bar 296, 10:00.0, only the kick comes back." })).toHaveClass("drop-flag", "possible");
    // the drop lines run on through the master lane: visible drops only
    expect(screen.getByTestId("master-lane").querySelectorAll(".drop-line")).toHaveLength(3);
  });

  it("marks beat unsure and bar start unsure stretches with a hatch / dotted line and a named chip", async () => {
    renderScreen();
    await loaded();
    showMarks();
    const unsure = within(parts()).getByRole("button", { name: "Beat unsure, 25:00.0 to 25:31.0." });
    expect(unsure).toHaveTextContent("Beat unsure");
    expect(unsure.closest(".grid-span")).toHaveClass("unsure");
    const contested = within(parts()).getByRole("button", { name: "Bar start unsure, 28:20.0 to 28:56.0." });
    expect(contested.closest(".grid-span")).toHaveClass("contested");
  });
});

describe("Song map: selection", () => {
  it("a click on a drop selects it by hit-testing and seeks to its time", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 208, pointerId: 1, button: 0 }); // 3 px right of Drop 1 (410 s)
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    expect(within(parts()).getByRole("button", { name: /^Drop 1, Song 1/ })).toHaveAttribute("aria-current", "true");
    expect(playheadAt()).toBe(410);
    expect(side().querySelector("dl.facts")).not.toBeNull();
    expect(side()).toHaveTextContent("6:50.0");
    expect(side()).toHaveTextContent("Kick and bass come back after 16 bars.");
    expect(side()).toHaveTextContent("Confidence: high.");
    expect(side()).toHaveTextContent("Found by BoothSync.");
  });

  it("the drop panel lists its flags as reasons, then its edit buttons", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Drop 2, Song 1/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2 · Song 1"));
    expect(side()).toHaveTextContent("Time not confirmed. The auto-cut will hold through it instead of cutting here.");
    expect(playheadAt()).toBe(810);
    expect(within(side()).getByRole("button", { name: "Remove drop" })).toBeInTheDocument();
    expect(within(side()).getByRole("button", { name: "Drop time is right" })).toBeInTheDocument();
  });

  it("a click on a possible drop's dashed line (below its head) selects it", async () => {
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 28, pointerId: 1, button: 0 });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop · Song 1"));
    expect(side()).toHaveTextContent("Only the kick comes back.");
    expect(side()).toHaveTextContent("Confidence: medium.");
    expect(side()).toHaveTextContent("Not used for cuts until you make it a drop.");
    // on Cuts the step has its own accent: Make it a drop is a plain button here (accent only on Drops)
    expect(within(side()).getByRole("button", { name: "Make it a drop" })).not.toHaveClass("primary");
    expect(a.getAnalysis).toHaveBeenCalledTimes(1);
  });

  it("a possible drop picked on Drops stays there: going to Cuts clears it, so Cuts keeps one accent", async () => {
    render(
      <MemoryRouter initialEntries={["/p/p1/drops"]}>
        <App />
      </MemoryRouter>,
    );
    await loaded();
    showMarks();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 28, pointerId: 1, button: 0 });
    await waitFor(() => expect(screen.getAllByText(/Possible drop|10:00/).length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("link", { name: /^Cuts/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());
    expect(screen.queryByRole("button", { name: "Make it a drop" })).toBeNull();
  });

  it("a click on a part selects it and seeks to the point clicked; ⇧-click extends to a range", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 175, pointerId: 1, button: 0 }); // 350 s, in the build
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Build · Song 1"));
    expect(playheadAt()).toBe(350);
    expect(side()).toHaveTextContent("5:00.0 – 6:50.0");
    expect(side()).toHaveTextContent("146–200 · 55 bars");
    expect(fact("Energy")).toBe("Medium");
    fireEvent.pointerDown(parts(), { clientX: 350, pointerId: 1, button: 0, shiftKey: true }); // 700 s, the groove
    await waitFor(() => expect(sideTitle()).toHaveTextContent("3 sections selected"));
    expect(side()).toHaveTextContent("5:00.0 – 15:00.0");
  });

  it("a song's key rides with its BPM on the map and in the panel", async () => {
    const v = ready();
    v.songs![1] = { ...v.songs![1], key: "8A", key_name: "A minor", key_confidence: 0.9 };
    a.getAnalysis.mockResolvedValue(v);
    renderScreen();
    await loaded();
    const song2 = within(strip()).getByRole("button", { name: "Song 2, 121.0 to 123.0 BPM, key 8A · A minor, 16:40.0 to 33:10.0." });
    expect(song2).toHaveAttribute("title", "Song 2 · 121.0 to 123.0 BPM · 8A · A minor");
    fireEvent.click(song2);
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 2"));
    expect(side()).toHaveTextContent("121.0 to 123.0 BPM");
  });

  it("a click on a song selects it; the panel shows range, bars, BPM and drop counts", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(strip()).getByRole("button", { name: /^Song 2, / }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 2"));
    expect(side()).toHaveTextContent("16:40.0 – 33:10.0");
    expect(side()).toHaveTextContent("496–990");
    expect(side()).toHaveTextContent("121.0 to 123.0 BPM");
    expect(side()).toHaveTextContent("1 drop · 0 possible");
    expect(playheadAt()).toBe(1000);
  });

  it("span chips select the stretch and explain it", async () => {
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Beat unsure,/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Beat unsure"));
    expect(side()).toHaveTextContent("The beat couldn't be tracked here. The auto-cut holds the cut through this stretch instead of cutting.");
    fireEvent.click(within(parts()).getByRole("button", { name: /^Bar start unsure,/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Bar start unsure"));
    expect(side()).toHaveTextContent("BoothSync isn't sure which beat is beat 1 here.");
    expect(side()).toHaveTextContent("18 bars");
  });

  it("Esc clears the selection: on Cuts the song map's panel goes, leaving the Cuts panel alone", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Drop 1, Song 1/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());
  });

  it("falls back to the summary when the selected item is gone after a refetch", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Drop 1, Song 1/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    const d = analysisData();
    a.getAnalysis.mockResolvedValue(ready({ drops: d.drops.filter((x) => x.t !== 410) }));
    act(() => emit({ type: "reconnected" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());
  });
});

describe("Song map: summary and keys", () => {
  it("summarises songs, drops, the To check list, beat unsure and the analysis footer", async () => {
    await renderSummary();
    await loaded();
    expect(sideTitle()).toHaveTextContent("Song map");
    expect(side()).toHaveTextContent("120.0 to 123.0 BPM");
    expect(side()).toHaveTextContent("2 songs · 3 drops · 1 possible");
    const list = within(side()).getByRole("list", { name: "To check" });
    const rows = within(list).getAllByRole("button");
    expect(rows).toHaveLength(4);
    [
      "Song 1 · Drop 1: not checked yet",
      "Song 1 · Drop 2: time not confirmed",
      "Bar start unsure at 28:20",
      "Song 2 · Drop 1: bar start unsure",
    ].forEach((name, i) => expect(rows[i]).toHaveAccessibleName(name)); // the ▲ / ┈ glyphs are aria-hidden
    expect(side()).toHaveTextContent("Beat unsure: 0:31 in 1 stretch");
    expect(side()).toHaveTextContent("Analyzed Nov 17, 21:14");
    expect(side()).not.toHaveTextContent("took 2:31"); // how long it took is the footer's tooltip
    expect(side().querySelector(".side-footer")).toHaveAttribute("title", "Analyzed Nov 17, 21:14 · took 2:31");
    expect(side()).not.toHaveTextContent("Your edits");
  });

  it("lists possible new songs: a dashed mark on the songs row; ▶ plays, New song here splits, Not one dismisses", async () => {
    const d = analysisData();
    a.getAnalysis.mockResolvedValue({ ...ready(), song_maybes: [1500] });
    a.patchOverrides.mockResolvedValue({ ...ready(), song_maybes: [1500] });
    void d;
    await renderSummary();
    await loaded();
    const list = within(side()).getByRole("list", { name: "Possible new songs" });
    expect(side()).toHaveTextContent("The sound changes here, but not clearly enough to start a song. New songs become chapters.");
    expect(within(list).getByText("25:00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Possible new song at 25:00. Play from 2 bars before." })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "New song at 25:00" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "split_song", t: 1500 }]));
    fireEvent.click(within(list).getByRole("button", { name: "No new song at 25:00" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "dismiss_song_maybe", t: 1500 }]));
  });

  it("the To check list: the count opens it, a line goes to its spot, its buttons settle it, and a song picked closes it", async () => {
    a.getProject.mockResolvedValue(withMaster({ cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("ok") } }));
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(410, { confidence: "low" })] }));
    a.patchOverrides.mockResolvedValue(ready({ drops: [drop(410, { confidence: "low", confirmed: true })] }));
    renderScreen();
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "1 to check" }));
    const list = screen.getByRole("region", { name: "To check" });
    fireEvent.click(within(list).getByRole("button", { name: /^Drop 1 may not be a drop/ }));
    expect(playheadAt()).toBe(410);
    expect(within(list).queryByRole("button", { name: "It's fine" })).toBeNull();
    fireEvent.click(within(list).getByRole("button", { name: "It is a drop" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [expect.objectContaining({ op: "confirm_drop" })]));
    expect(await within(list).findByText("You went through all 1.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "1 to check" })).toBeNull();
    fireEvent.click(within(strip()).getByRole("button", { name: /^Song 2/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "To check" })).toBeNull());
  });

  it("a To check row selects and seeks (Drops summary); on Cuts ⇧N walks the list and opens the song map's panel", async () => {
    await renderSummary();
    await loaded();
    fireEvent.click(within(side()).getByRole("button", { name: "Bar start unsure at 28:20" }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Bar start unsure"));
    expect(playheadAt()).toBe(1700);
    cleanup();
    renderScreen();
    await loaded();
    expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull();
    // the drops waiting for a yes or no first, in time order
    fireEvent.keyDown(window, { key: "N", code: "KeyN", shiftKey: true });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    fireEvent.keyDown(window, { key: "N", code: "KeyN", shiftKey: true });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2 · Song 1"));
    fireEvent.keyDown(window, { key: "N", code: "KeyN", shiftKey: true });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 2"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());
  });

  it("shows six To check rows, then how many more", async () => {
    const g = steadyGrid();
    g.contested = Array.from({ length: 8 }, (_, i): [number, number] => [100 + i * 100, 110 + i * 100]);
    a.getAnalysis.mockResolvedValue(ready({ grid: g, drops: [] }));
    await renderSummary();
    const list = await screen.findByRole("list", { name: "To check" });
    expect(within(list).getAllByRole("button")).toHaveLength(6);
    fireEvent.click(within(side()).getByRole("button", { name: "Check next" }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Bar start unsure"));
  });

  it("[ and ] select the previous / next drop (visible ones only) and move the playhead", async () => {
    renderScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    expect(playheadAt()).toBe(410);
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2 · Song 1")); // skips the possible drop at 600
    expect(playheadAt()).toBe(810);
    fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    // from the playhead, not the selected drop: at the end of the music, previous is the last one
    fireEvent.keyDown(window, { key: "End", code: "End", shiftKey: true });
    fireEvent.keyDown(window, { key: "[", code: "BracketLeft" });
    await waitFor(() => expect(playheadAt()).toBe(1710));
  });

  it("⌥[ and ⌥] step through possible drops", async () => {
    renderScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "‘", code: "BracketRight", altKey: true });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop · Song 1"));
    expect(playheadAt()).toBe(600);
    fireEvent.keyDown(window, { key: "“", code: "BracketLeft", altKey: true });
    await quiet();
    expect(sideTitle()).toHaveTextContent("Possible drop · Song 1"); // none before it
  });

  it("A plays from 2 bars before the selected drop", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    renderScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    fireEvent.keyDown(window, { key: "a", code: "KeyA" });
    expect(playheadAt()).toBe(406);
    expect(play).toHaveBeenCalled();
  });

  it("no drops: the summary invites the next step; one song: the split hint", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [], songs: [song("s1", 10, 1990, 120)] }));
    await renderSummary();
    await screen.findByRole("region", { name: "Song map details" });
    await waitFor(() => expect(side()).toHaveTextContent("No drops found. Put the playhead on one and press D, or make a possible drop a drop."));
    expect(side()).toHaveTextContent("One song so far. Press S at a track change to split it.");
    expect(head()).toHaveTextContent("0 drops");
  });

  it("counts edits and lists orphaned ones", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ overrides: { drops_moved: [{ from_t: 1357, to_t: 1361, orphaned: true }], drops_added: [{ t: 410, orphaned: false }] } }),
    );
    await renderSummary();
    await loaded();
    expect(side()).toHaveTextContent("Your edits2");
    expect(side()).toHaveTextContent("1 of your edits no longer match the new analysis and have no effect.");
    expect(side()).toHaveTextContent("Drop moved from 22:37: no drop found there now");
  });
});

describe("Song map: analysis states", () => {
  const view = (v: AnalysisView) => a.getAnalysis.mockResolvedValue(v);

  it("queued", async () => {
    view({ status: "pending", job_id: "a1", progress: 0, message: "" });
    renderScreen();
    expect(await within(await stripReady()).findByText("Music analysis is queued.")).toBeInTheDocument();
    expect(head()).toHaveTextContent("Queued");
  });

  it("running, first analysis: empty rows, progress in the head and the panel", async () => {
    view({ status: "running", job_id: "a1", progress: 0.42, message: "Splitting the song (3/8)" });
    a.projectJobs.mockResolvedValue([job("a1", { kind: "analyze", status: "running", progress: 0.42, message: "Splitting the song (3/8)" })]);
    renderScreen();
    expect(await within(await stripReady()).findByText("Analyzing the music…")).toBeInTheDocument();
    expect(head()).toHaveTextContent("Analyzing… 42%");
    expect(within(side()).getByRole("progressbar", { name: "Music analysis" })).toHaveAttribute("aria-valuenow", "42");
    expect(side()).toHaveTextContent("Splitting the song (3/8)");
    expect(within(strip()).queryAllByRole("button")).toHaveLength(0);
  });

  it("re-run of the same master keeps the map at full strength", async () => {
    view({ ...ready(), status: "running", progress: 0.1, message: "Beats" });
    renderScreen();
    await loaded();
    expect(head()).toHaveTextContent("Re-analyzing… 10%");
    expect(strip()).not.toHaveClass("dim");
  });

  it("ready without beats", async () => {
    view(ready({ grid: steadyGrid(0, 0), drops: [], parts: [] }));
    renderScreen();
    expect(await within(await stripReady()).findByText("No steady beat found in this music.")).toBeInTheDocument();
    expect(side()).toHaveTextContent("No steady beat found in this music.");
  });

  it("stale with the previous map: 45%, read-only, out of date, Re-run analysis", async () => {
    view({ ...ready(), status: "stale" });
    a.reanalyze.mockResolvedValue(job("a2", { kind: "analyze", status: "queued" }));
    renderScreen();
    await loaded();
    expect(strip()).toHaveClass("dim");
    expect(within(head()).getByText("Out of date").parentElement).toHaveClass("lane-dot", "review");
    expect(within(strip()).getByText(/The music changed\./)).toBeInTheDocument();
    expect(side()).toHaveTextContent("The music changed: this is the old map, read-only. Your edits come back after the new analysis.");
    const rerun = within(side()).getByRole("button", { name: "Re-run analysis" });
    expect(rerun).toHaveClass("btn", "primary");
    fireEvent.click(rerun);
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledWith("p1"));
  });

  it("one accent per screen: on Cuts with no edit yet, Make cuts is the accent and Re-run analysis is plain", async () => {
    a.getProject.mockResolvedValue(withMaster({ cameras: [cam("Cam 1", [rec("r1", { duration_s: 300 })], "c1")], sync: { r1: { ...sync("ok"), offset_s: -100 } } }));
    a.getEdit.mockResolvedValue({ status: "none", edit: null, settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: { motion: { on: true, intensity: 50 }, parts: [], kinds: {}, songs: [] }, footage: {}, blocked_reason: null, warning: null } as never);
    view({ ...ready(), status: "stale" });
    renderScreen();
    await loaded();
    const rerun = await within(side()).findByRole("button", { name: "Re-run analysis" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Make cuts" })).toHaveClass("primary"));
    expect(rerun).not.toHaveClass("primary");
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("stale while the new analysis runs: progress instead of the button", async () => {
    view({ ...ready(), status: "stale", job_id: "a2", progress: 0.42, message: "Beats" });
    renderScreen();
    await loaded();
    expect(head()).toHaveTextContent("Out of date");
    expect(head()).toHaveTextContent("42%");
    expect(within(strip()).getByText("The music changed. Showing the last song map until the new one is ready.")).toBeInTheDocument();
    expect(within(side()).queryByRole("button", { name: "Re-run analysis" })).toBeNull();
    expect(within(side()).getByRole("progressbar", { name: "Music analysis" })).toBeInTheDocument();
  });

  it("failed: lane-note and panel offer Retry, with the engine detail behind Why", async () => {
    view({ status: "failed", job_id: "a1", detail: "RuntimeError: boom" });
    a.reanalyze.mockResolvedValue(job("a2", { kind: "analyze", status: "queued" }));
    renderScreen();
    expect(await within(await stripReady()).findByText(/Music analysis failed\./)).toBeInTheDocument();
    expect(head()).toHaveTextContent("Analysis failed");
    expect(side()).toHaveTextContent("RuntimeError: boom");
    fireEvent.click(within(strip()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledTimes(1));
    fireEvent.click(within(side()).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledTimes(2));
  });

  it("model unavailable and unreadable analysis copy", async () => {
    view({ status: "failed", code: "model_unavailable", detail: "ModelUnavailable: htdemucs" });
    const { unmount } = renderScreen();
    expect(await screen.findByText("BoothSync needs one download to find your drops. Connect to the internet, then try again.")).toBeInTheDocument();
    unmount();
    view({ status: "failed", code: "model_download_failed", detail: "ModelDownloadFailed: Couldn't download the song splitter" });
    const second = renderScreen();
    expect(await screen.findByText("Couldn't download what BoothSync needs to find drops (84 MB, once). Connect to the internet, then try again.")).toBeInTheDocument();
    expect(within(side()).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    second.unmount();
    view({ status: "failed", code: "unreadable_analysis", detail: "x" });
    renderScreen();
    expect(await screen.findByText("The saved analysis couldn't be read. Re-run it to rebuild the map.")).toBeInTheDocument();
    expect(within(side()).getByRole("button", { name: "Re-run analysis" })).toBeInTheDocument();
  });

  it("master offline without an analysis", async () => {
    a.getProject.mockResolvedValue(withMaster({ master_offline: true }));
    view({ status: "pending", detail: "master_offline" });
    renderScreen();
    expect(await within(await stripReady()).findByText("Connect the music's drive to analyze it.")).toBeInTheDocument();
    expect(head()).toHaveTextContent("Music offline");
  });

  it("master unset with cameras: the strip says so and there is no side panel", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: { ...sync("ok", 0.97), offset_s: 0 } } }));
    view({ status: "pending", detail: "no_master" });
    renderScreen();
    expect(await within(await stripReady()).findByText("No music yet.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull();
  });

  it("an empty project (no master, no cameras): one way back to Import, no empty timeline (audit U20)", async () => {
    a.getProject.mockResolvedValue(project({ master_audio: null }));
    view({ status: "pending", detail: "no_master" });
    renderScreen();
    expect(await screen.findByRole("heading", { name: "Nothing imported yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Import" })).toHaveAttribute("href", "/p/p1/import");
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
    expect(screen.queryByRole("group", { name: /^Song map/ })).toBeNull();
  });
});

describe("Song map: refresh, re-run and announcements", () => {
  it("progress comes from job events; a finished job refetches and is announced with its result", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.1, message: "Stems" });
    renderScreen();
    await waitFor(() => expect(head()).toHaveTextContent("Analyzing… 10%"));
    act(() => emit({ type: "job", job: job("a1", { kind: "analyze", status: "running", progress: 0.5, message: "Beats" }) }));
    await waitFor(() => expect(head()).toHaveTextContent("Analyzing… 50%"));
    expect(a.getAnalysis).toHaveBeenCalledTimes(1);
    a.getAnalysis.mockResolvedValue(ready());
    act(() => emit({ type: "job", job: job("a1", { kind: "analyze", status: "done", progress: 1 }) }));
    await loaded();
    await waitFor(() => expect(screen.getByTestId("song-map-live")).toHaveTextContent("Music analysis done: 3 drops, 2 songs."));
    expect(document.body.textContent).not.toMatch(/Music analysis done\./); // the generic job announcement is not doubled
  });

  it("a failed job is announced", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.1, message: "Stems" });
    renderScreen();
    await waitFor(() => expect(head()).toHaveTextContent("Analyzing… 10%"));
    a.getAnalysis.mockResolvedValue({ status: "failed", job_id: "a1", code: "model_unavailable", detail: "ModelUnavailable: x" });
    act(() => emit({ type: "job", job: job("a1", { kind: "analyze", status: "failed", error: "ModelUnavailable: x" }) }));
    await waitFor(() =>
      expect(screen.getByTestId("song-map-live")).toHaveTextContent(
        "Music analysis failed: BoothSync needs one download to find your drops. Connect to the internet, then try again.",
      ),
    );
  });

  it("refetches on reconnect", async () => {
    renderScreen();
    await loaded();
    act(() => emit({ type: "reconnected" }));
    await waitFor(() => expect(a.getAnalysis.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("song map ⋯ menu moves with arrow keys", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    const menu = screen.getByRole("menu");
    const enabled = within(menu)
      .getAllByRole("menuitem")
      .filter((b) => !(b as HTMLButtonElement).disabled);
    expect(enabled.length).toBeGreaterThan(1);
    expect(enabled[0]).toHaveFocus();
    const spy = vi.fn();
    window.addEventListener("keydown", spy);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(enabled[1]).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(enabled[enabled.length - 1]).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(enabled[0]).toHaveFocus();
    window.removeEventListener("keydown", spy);
    expect(spy).not.toHaveBeenCalled(); // the arrows never reach the timeline
  });

  it("Re-run analysis… in the ⋯ menu confirms, then POSTs", async () => {
    a.reanalyze.mockResolvedValue(job("a2", { kind: "analyze", status: "queued" }));
    renderScreen();
    await loaded();
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Re-run analysis…" }));
    const dlg = screen.getByRole("dialog", { name: "Re-run music analysis?" });
    expect(dlg).toHaveTextContent("Takes about 3 minutes. You can keep working. Your edits are kept and re-applied to the new result.");
    expect(within(dlg).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dlg).getByRole("button", { name: "Re-run analysis" }));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Re-run is disabled with the reason while the master is offline", async () => {
    a.getProject.mockResolvedValue(withMaster({ master_offline: true }));
    renderScreen();
    await loaded();
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    expect(screen.getByRole("menuitem", { name: "Re-run analysis…" })).toBeDisabled();
    expect(screen.getByRole("menu")).toHaveTextContent("Connect the drive to re-run.");
  });
});

describe("Song map: other drops", () => {
  it("a possible drop within 12 px of a visible one gets no head of its own", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(410, { id: "d1" }), drop(420, { id: "d2", visible: false, kind: "bass_only" })] }));
    renderScreen();
    await loaded();
    expect(within(parts()).queryByRole("button", { name: /^Possible drop/ })).toBeNull();
    fireEvent.keyDown(window, { key: "‘", code: "BracketRight", altKey: true });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop · Song 1")); // still reachable with ⌥]
  });
});

describe("Song map: shortcut sheet", () => {
  it("lists the song map keys on the Timeline sheet", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Help" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Keyboard shortcuts/ }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet).toHaveTextContent("Previous or next drop");
    expect(sheet).toHaveTextContent("Previous or next possible drop"); // the grouped sheet (Phase 4a final review)
    expect(sheet).toHaveTextContent("Next thing to check");
    expect(sheet).toHaveTextContent("Play from 2 bars before the selection");
    expect(sheet).toHaveTextContent("Cancel a drag, or clear the selection");
    // the full wording is each line's tooltip
    expect(within(sheet).getByText("Play from 2 bars before the selection")).toHaveAttribute("title", expect.stringContaining("the selected drop, boundary or stretch"));
  });
});

describe("Song map: fix round 1", () => {
  const view = (v: AnalysisView) => a.getAnalysis.mockResolvedValue(v);

  it("veils the strip outside the master, like every other row", async () => {
    // a camera starts 100 s before master 0: the extent is -100..2000 s
    a.getProject.mockResolvedValue(
      withMaster({ cameras: [cam("Cam 1", [rec("r1", { duration_s: 300 })], "c1")], sync: { r1: { ...sync("ok"), offset_s: -100 } } }),
    );
    renderScreen();
    await loaded();
    expect(strip().querySelectorAll(".outside-master").length).toBeGreaterThanOrEqual(1);
  });

  it("failed with a previous map: dimmed, read-only, out of date, failure notice above the summary, no review queue", async () => {
    view({ ...ready(), status: "failed", current: false, job_id: "a2", detail: "RuntimeError: boom" });
    renderScreen();
    await loaded();
    const g = strip();
    expect(g).toHaveClass("dim");
    expect(g).toHaveAccessibleName("Song map, out of date");
    expect(g).toHaveAccessibleDescription(/Music analysis failed\./);
    expect(within(head()).getByText(/^Out of date/).parentElement).toHaveClass("lane-dot", "failed");
    expect(head()).toHaveTextContent("Analysis failed");
    expect(head()).not.toHaveTextContent("to check");
    const notice = side().querySelector(".notice.error");
    expect(notice).toHaveTextContent("Music analysis failed.");
    expect(side().querySelector(".side-body.dim")).not.toBeNull();
    expect(side()).toHaveTextContent("2 songs · 3 drops · 1 possible");
    expect(within(side()).queryByRole("button", { name: "Check next" })).toBeNull();
  });

  it("stale: the panel body is dimmed and the queue is not offered", async () => {
    view({ ...ready(), status: "stale", job_id: "a2", progress: 0.42, message: "Beats" });
    renderScreen();
    await loaded();
    expect(head()).toHaveTextContent("Re-analyzing… 42%");
    expect(head()).not.toHaveTextContent("to check");
    expect(strip()).toHaveAccessibleName("Song map, out of date");
    expect(side().querySelector(".side-body.dim")).not.toBeNull();
    expect(within(side()).queryByRole("button", { name: "Check next" })).toBeNull();
  });

  it("stale for another master path: analysing the new master", async () => {
    view({ status: "stale", job_id: "a2", progress: 0.2, message: "Stems" });
    renderScreen();
    expect(await within(await stripReady()).findByText("Analyzing the new music.")).toBeInTheDocument();
    expect(head()).toHaveTextContent("Analyzing… 20%");
    expect(within(side()).getByRole("progressbar", { name: "Music analysis" })).toBeInTheDocument();
  });

  it("a cancelled analysis is not 'queued': it offers Re-run analysis", async () => {
    view({ status: "pending", job_id: "a1" });
    a.reanalyze.mockResolvedValue(job("a2", { kind: "analyze", status: "queued" }));
    renderScreen();
    expect(await within(await stripReady()).findByText(/Music analysis was canceled\./)).toBeInTheDocument();
    expect(head()).toHaveTextContent("Canceled");
    expect(screen.queryByText("Music analysis is queued.")).toBeNull();
    fireEvent.click(within(strip()).getByRole("button", { name: "Re-run analysis" }));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledTimes(1));
    fireEvent.click(within(side()).getByRole("button", { name: "Re-run analysis" }));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalledTimes(2));
  });

  it("a failed GET says so and retries; the map appears when it loads", async () => {
    a.getAnalysis.mockRejectedValueOnce(new Error("boom"));
    renderScreen();
    expect(await within(await stripReady()).findByText(/Couldn't load the song map\./)).toBeInTheDocument();
    expect(side()).toHaveTextContent("Couldn't load the song map.");
    fireEvent.click(within(strip()).getByRole("button", { name: "Try again" }));
    await loaded();
    expect(screen.queryByText(/Couldn't load the song map/)).toBeNull();
  });

  it("engine lost: the last map stays, read-only, and Re-run says why it is disabled", async () => {
    renderScreen();
    await loaded();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() => emit({ type: "disconnected" }));
    act(() => vi.advanceTimersByTime(3100));
    expect(strip()).toHaveClass("read-only");
    expect(strip()).not.toHaveClass("dim");
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    const item = screen.getByRole("menuitem", { name: "Re-run analysis…" });
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("BoothSync isn't responding. Quit and reopen it, then try again.");
  });

  it("a disabled Re-run shows its reason in the lane-note and the panel", async () => {
    a.getProject.mockResolvedValue(withMaster({ master_offline: true }));
    view({ ...ready(), status: "stale" });
    renderScreen();
    await loaded();
    expect(within(strip()).getByRole("button", { name: "Re-run analysis" })).toBeDisabled();
    expect(within(strip()).getByText("Connect the drive to re-run.")).toBeInTheDocument();
    expect(within(side()).getByRole("button", { name: "Re-run analysis" })).toBeDisabled();
    expect(within(side()).getByText("Connect the drive to re-run.")).toBeInTheDocument();
  });

  it("tabs through the parts row in time order", async () => {
    renderScreen();
    await loaded();
    const ts = within(parts())
      .getAllByRole("button")
      .map((b) => Number(b.getAttribute("data-t")));
    expect(ts.every((t) => Number.isFinite(t))).toBe(true);
    expect(ts).toEqual([...ts].sort((x, y) => x - y));
    expect(ts).toContain(410);
  });

  it("a re-run start error clears once a job starts, and a dialog error is not repeated in the panel", async () => {
    view({ ...ready(), status: "stale" });
    a.reanalyze.mockRejectedValue(new Error("nope"));
    renderScreen();
    await loaded();
    fireEvent.click(within(side()).getByRole("button", { name: "Re-run analysis" }));
    expect(await within(side()).findByRole("alert")).toBeInTheDocument();
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale", job_id: "a3", progress: 0, message: "" });
    act(() => emit({ type: "job", job: job("a3", { kind: "analyze", status: "queued" }) }));
    await waitFor(() => expect(within(side()).queryByRole("alert")).toBeNull());
    // the dialog path: the error shows once, in the dialog
    view({ ...ready() });
    act(() => emit({ type: "reconnected" }));
    await waitFor(() => expect(head()).toHaveTextContent(/\d+ drops/));
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Re-run analysis…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Re-run analysis" }));
    await waitFor(() => expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeInTheDocument());
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });
});

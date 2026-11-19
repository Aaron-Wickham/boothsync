import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisView, EffectiveDrop, EngineEvent, Project } from "../api/types";
import { analysisData, drop, ready } from "../test/analysisFixtures";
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
import App from "../App";

const a = vi.mocked(api);
const TRACK_W = 1000;

/** Master 2000 s over 1000 px: 1 px = 2 s. */
const withMaster = (over: Partial<Project> = {}) => project({ master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 }, ...over });

function Where() {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
}
function renderScreen(path = "/p/p1/drops") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
}

/** The fixture with `change` applied (ids renumbered like the engine's). */
function answer(change: (d: AnalysisData) => void): AnalysisView {
  const d = analysisData();
  change(d);
  d.drops.sort((x, y) => x.t - y.t).forEach((x, i) => (x.id = `d${i + 10}`));
  return { status: "ready", current: true, job_id: "a1", ...d };
}
const setDrop = (d: AnalysisData, t: number, over: Partial<EffectiveDrop>) => {
  const i = d.drops.findIndex((x) => x.t === t);
  d.drops[i] = { ...d.drops[i], ...over };
};
/** The fixture with every found drop confirmed. */
const allConfirmed = (d: AnalysisData) => d.drops.forEach((x) => x.visible && (x.confirmed = true));

let play: ReturnType<typeof vi.spyOn>;
let emit: (e: EngineEvent) => void = () => {};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem("setcut:tour:drops", "1"); // the tour has its own tests below
  seeStepTours(); // the Cuts, Motion and Clips tours too (TimelineScreen.test)
  vi.mocked(subscribe).mockImplementation((cb: (e: EngineEvent) => void) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(withMaster());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockReturnValue(new Promise(() => {})); // the edit is not under test here
  a.patchOverrides.mockResolvedValue(ready());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const panel = () => screen.getByRole("region", { name: "Drops" });
const strip = () => screen.getByRole("region", { name: "Next step" });
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const primaries = () => document.querySelectorAll(".btn.primary");
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });
const list = () => within(panel()).getByRole("list", { name: "Drops and maybes" });
const loaded = async () => {
  await screen.findByRole("list", { name: "Drops and maybes" });
};
const btn = (name: string | RegExp) => within(panel()).getByRole("button", { name });
const cards = () => within(list()).getAllByRole("button", { name: /^(Drop|Maybe) at / });
/** the card at `time` ("0:06:50") */
const card = (time: string) => within(list()).getByRole("button", { name: new RegExp(`^(Drop|Maybe) at ${time}`) });
const answers = () => within(panel()).getByRole("group", { name: /^Answer the / });
const openAt = () => answers().getAttribute("aria-label");
const actions = async () => {
  await userEvent.click(within(panel()).getByRole("button", { name: "Drops actions" }));
  return screen.findByRole("menu");
};

describe("Drops panel: the cards", () => {
  it("one card per drop and maybe, in time order, with its frame; the first that needs an answer is open; one amber", async () => {
    renderScreen();
    await loaded();
    expect(within(panel()).getByRole("heading", { name: "Drops" })).toBeInTheDocument();
    expect(panel().querySelector(".drops-head")).toHaveTextContent("Drops3");
    expect(cards().map((c) => c.getAttribute("aria-label"))).toEqual([
      "Drop at 0:06:50, Song 1, Found",
      "Maybe at 0:10:00, Song 1, Maybe",
      "Drop at 0:13:30, Song 1, Needs a listen",
      "Drop at 0:28:30, Song 2, Needs a listen",
    ]);
    expect(cards()[0].querySelector("img")).toHaveAttribute("src", "/api/projects/p1/frame?t=410.50");
    expect(cards()[0]).toHaveAttribute("aria-current", "true");
    expect(openAt()).toBe("Answer the drop at 0:06:50");
    for (const n of [/^Keep/, /^Not a drop/, "1 bar earlier", "1 bar later"]) expect(within(answers()).getByRole("button", { name: n })).toBeInTheDocument();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("Keep");
    expect(within(strip()).getByRole("button", { name: "Continue to Cuts" })).not.toHaveClass("primary");
  });

  it("clicking a card selects it on the song map and plays it from 2 bars before", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(card("0:13:30"));
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:13:30"));
    expect(playheadAt()).toBe(806);
    expect(play).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Drop 2, Song 1/ })).toHaveClass("selected");
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    expect(playheadAt()).toBe(596);
    expect(within(answers()).queryByRole("button", { name: "1 bar later" })).toBeNull(); // a maybe isn't moved
  });

  it("Keep confirms (confirm_drop) and opens the next that needs an answer, wrapping", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 810, { confirmed: true })));
    a.patchOverrides.mockResolvedValue(answer((d) => (setDrop(d, 810, { confirmed: true }), setDrop(d, 1710, { confirmed: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(card("0:28:30"));
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:28:30"));
    fireEvent.click(within(answers()).getByRole("button", { name: /^Keep/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "confirm_drop", t: 1710 }]));
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:06:50")); // wraps past the confirmed 810
    expect(playheadAt()).toBe(410);
  });

  it("a confirmed drop reads ✓ Kept and can't be kept again", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { confirmed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(card("0:06:50"));
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:06:50"));
    expect(within(answers()).getByRole("button", { name: /✓ Kept/ })).toBeDisabled();
    expect(cards()[0]).toHaveAccessibleName("Drop at 0:06:50, Song 1, Confirmed");
  });

  it("the bar buttons move the drop; Not a drop removes it", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(answers()).getByRole("button", { name: "1 bar later" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 412 }]));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved")); // the engine's answer: back at 410
    fireEvent.click(within(answers()).getByRole("button", { name: "1 bar earlier" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 408 }]));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved"));
    expect(screen.queryByText(/removed$/)).toBeNull(); // moving a drop says nothing over the cards
    fireEvent.click(within(answers()).getByRole("button", { name: /^Not a drop/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 410 }]));
    expect(screen.getByText("Drop at 0:06:50 removed")).toBeInTheDocument();
  });

  it("[ ] still step through the drops on the timeline; the open card follows", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight" });
    key("]", { code: "BracketRight" });
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:13:30"));
    expect(playheadAt()).toBe(810);
    key("[", { code: "BracketLeft" });
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:06:50"));
  });

  it("no drops and no maybes: says so, and Mark drop is the way to add one", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("No drops yet. Press D on one.");
    expect(within(panel()).queryByRole("button", { name: /Play through/ })).toBeNull();
    expect(btn(/^＋ Mark drop/)).toBeInTheDocument();
  });

  it("an off-bar drop: Keep snaps it to the nearest bar line and confirms it, one step", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { t: 410.6, off_downbeat: true })));
    renderScreen();
    await loaded();
    fireEvent.click(within(answers()).getByRole("button", { name: /^Keep/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410.6, to: 410 }, { op: "confirm_drop", t: 410 }]));
  });

  it("an off-bar drop whose bar line is taken: no Keep, it says to move it first; Y does nothing", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => d.drops.push(drop(1709.4, { off_downbeat: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(card("0:28:29"));
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:28:29"));
    expect(answers()).toHaveTextContent("Off the beat: move it a bar first");
    expect(within(answers()).queryByRole("button", { name: /^Keep/ })).toBeNull();
    key("y", { code: "KeyY" });
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Drops panel: maybes", () => {
  const maybes = () =>
    answer((d) => {
      d.drops.push(drop(1200, { visible: false, confidence: "high", kind: "full" }), drop(300, { visible: false, confidence: "low", dismissed: true }));
    });

  it("unanswered maybes sit between the drops; a dismissed one isn't listed", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    expect(cards().map((c) => c.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Drop at 0:06:50", "Maybe at 0:10:00", "Drop at 0:13:30", "Maybe at 0:20:00", "Drop at 0:28:30",
    ]);
    expect(card("0:20:00").closest("li")).toHaveClass("maybe");
  });

  it("Keep makes a maybe a drop with its time confirmed (one step); Y does the same", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    fireEvent.click(card("0:20:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:20:00"));
    fireEvent.click(within(answers()).getByRole("button", { name: /^Keep/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 }]));
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    key("y", { code: "KeyY" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "promote_drop", t: 600 }, { op: "confirm_drop", t: 600 }]));
  });

  it("N marks a maybe not a drop: it leaves the list", async () => {
    a.patchOverrides.mockResolvedValue(answer((d) => setDrop(d, 600, { dismissed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    key("n", { code: "KeyN" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "dismiss_possible", t: 600 }]));
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Maybe at/ })).toBeNull());
  });

  it("Not a drop, then ⌘Z: the maybe is back on the list", async () => {
    const dismissed = answer((d) => {
      setDrop(d, 600, { dismissed: true });
      d.overrides.drops_dismissed = [{ t: 600, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(dismissed).mockResolvedValueOnce(ready());
    renderScreen();
    await loaded();
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    fireEvent.click(within(answers()).getByRole("button", { name: /^Not a drop/ }));
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Maybe at/ })).toBeNull());
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_dismissed: [] }) }]);
    await waitFor(() => expect(card("0:10:00")).toBeInTheDocument());
  });

  it("Not a drop says so over the cards; its Undo is ⌘Z: the maybe comes back and the note goes", async () => {
    const dismissed = answer((d) => {
      setDrop(d, 600, { dismissed: true });
      d.overrides.drops_dismissed = [{ t: 600, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(dismissed).mockResolvedValueOnce(ready());
    renderScreen();
    await loaded();
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    fireEvent.click(within(answers()).getByRole("button", { name: /^Not a drop/ }));
    const note = await screen.findByText("0:10:00: not a drop");
    expect(note.closest('[role="status"]')).not.toBeNull();
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Maybe at/ })).toBeNull());
    fireEvent.click(within(note.closest('[role="status"]') as HTMLElement).getByRole("button", { name: "Undo the removal" }));
    expect(screen.queryByText("0:10:00: not a drop")).toBeNull();
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_dismissed: [] }) }]);
    await waitFor(() => expect(card("0:10:00")).toBeInTheDocument());
  });

  it("a dismissal the engine still applies after a re-analysis keeps it off the list", async () => {
    a.getAnalysis.mockResolvedValue(
      answer((d) => {
        setDrop(d, 600, { t: 600.02, anchor_t: 600.02, dismissed: true });
        d.overrides.drops_dismissed = [{ t: 600, orphaned: false }];
      }),
    );
    renderScreen();
    await loaded();
    expect(within(list()).queryByRole("button", { name: /^Maybe at/ })).toBeNull();
  });

  it("dismissing the last one that needs an answer clears the selection: no dismissed drop is drawn", async () => {
    a.getAnalysis.mockResolvedValue(answer(allConfirmed));
    a.patchOverrides.mockResolvedValue(answer((d) => (allConfirmed(d), setDrop(d, 600, { dismissed: true }))));
    const possibleFlags = () => [...screen.getByTestId("parts-row").querySelectorAll(".drop-flag.possible")].map((f) => (f as HTMLElement).dataset.t);
    renderScreen();
    await loaded();
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(possibleFlags()).toEqual(["600"]));
    fireEvent.click(within(answers()).getByRole("button", { name: /^Not a drop/ }));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved"));
    expect(possibleFlags()).toEqual([]);
  });
});

describe("Drops panel: answering the maybes at once", () => {
  const scored = () =>
    answer((d) => {
      setDrop(d, 600, { score: 0.15 });
      d.drops.push(
        drop(1200, { visible: false, confidence: "medium", kind: "full", score: 0.7 }),
        drop(1300, { visible: false, confidence: "medium", kind: "full", score: 0.75 }),
        drop(1500, { visible: false, confidence: "low", kind: "kick_only", score: 0.15 }),
        drop(1600, { visible: false, confidence: "medium", kind: "bass_only", score: 0.5 }),
      );
    });

  it("the ⋯ menu makes the likely ones drops in one step, and marks the unlikely ones not drops in one step", async () => {
    a.getAnalysis.mockResolvedValue(scored());
    a.patchOverrides.mockResolvedValue(scored()); // the engine's answer is not under test: the list stays
    renderScreen();
    await loaded();
    await userEvent.click(within(await actions()).getByRole("menuitem", { name: "Make the 2 likely maybes drops" }));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenCalledWith("p1", [
        { op: "promote_drop", t: 1300 }, { op: "confirm_drop", t: 1300 },
        { op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 },
      ]),
    );
    await userEvent.click(within(await actions()).getByRole("menuitem", { name: "Mark the 2 unlikely maybes not drops" }));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "dismiss_possible", t: 600 }, { op: "dismiss_possible", t: 1500 }]),
    );
  });

  it("offers no batch for a single likely or unlikely one, and none without scores", async () => {
    renderScreen();
    await loaded();
    const menu = await actions();
    expect(within(menu).queryByRole("menuitem", { name: /likely/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Song map summary" })).toBeInTheDocument();
  });

  it("a maybe's mark says how likely it is", async () => {
    a.getAnalysis.mockResolvedValue(scored());
    renderScreen();
    await loaded();
    expect(card("0:21:40").querySelector(".drop-card-mark")).toHaveAttribute("title", "Likely a drop");
  });
});

describe("Drops panel: Play through", () => {
  it("plays each card from 2 bars before; Stop ends it and pauses", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn("▶ Play through"));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(playheadAt()).toBe(406);
    expect(btn("■ Stop")).toBeInTheDocument();
    fireEvent.click(btn("■ Stop"));
    await waitFor(() => expect(btn("▶ Play through")).toBeInTheDocument());
  });
});

describe("Drops panel: bass jumps and Mark drop", () => {
  const withMissed = () =>
    ready({ missed: [{ t: 722, bar: 357, song_id: "s1" }, { t: 1302, bar: 647, song_id: "s2" }] });

  it("lists where the bass gets big; ▶ plays from 2 bars before; Mark drop adds at the nearest bar", async () => {
    a.getAnalysis.mockResolvedValue(withMissed());
    renderScreen();
    await loaded();
    const missed = within(panel()).getByRole("list", { name: "Bass jumps, no drop" });
    const rows = within(missed).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual(["0:12:02Song 1▶", "0:21:42Song 2▶"]);
    fireEvent.click(rows[0]);
    expect(playheadAt()).toBe(718);
    expect(play).toHaveBeenCalled();
    const mark = btn(/^＋ Mark drop/);
    expect(mark).not.toHaveClass("primary");
    expect(mark).toHaveTextContent("＋ Mark drop · 0:11:58");
    fireEvent.click(mark);
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 718 }, { op: "confirm_drop", t: 718 }]));
  });

  it("no low-band data: no bass list", async () => {
    renderScreen();
    await loaded();
    expect(within(panel()).queryByRole("list", { name: "Bass jumps, no drop" })).toBeNull();
  });

  it("D adds a confirmed drop at the playhead, even with a maybe open", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(card("0:10:00"));
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 596 }, { op: "confirm_drop", t: 596 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("adding a drop on the Drops step confirms it in the same PATCH: done stays done", async () => {
    const doneMap = (d: AnalysisData) => (allConfirmed(d), setDrop(d, 600, { dismissed: true }));
    a.getAnalysis.mockResolvedValue(answer(doneMap));
    a.patchOverrides.mockResolvedValue(answer((d) => (doneMap(d), d.drops.push(drop(1300, { source: "user", confirmed: true })))));
    renderScreen();
    await loaded();
    expect(within(strip()).getByRole("button", { name: "Continue to Cuts" })).toHaveClass("primary");
    fireEvent.click(btn(/^＋ Mark drop/));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
    await waitFor(() => expect(cards()).toHaveLength(4));
    expect(within(strip()).getByRole("button", { name: "Continue to Cuts" })).toHaveClass("primary");
  });
});

describe("Drops panel: keys and states", () => {
  it("Y and N do nothing while typing or behind an open menu", async () => {
    renderScreen();
    await loaded();
    const input = document.createElement("input");
    document.body.appendChild(input);
    fireEvent.keyDown(input, { key: "y", code: "KeyY" });
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    key("y", { code: "KeyY" });
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchOverrides).not.toHaveBeenCalled();
    input.remove();
  });

  it("⌥[ ⌥] step through the cards (wrapping); ⌥← ⌥→ move the open drop a bar", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(openAt()).toBe("Answer the maybe at 0:10:00"));
    expect(playheadAt()).toBe(600);
    key("[", { code: "BracketLeft", altKey: true });
    key("[", { code: "BracketLeft", altKey: true }); // wraps to the last
    await waitFor(() => expect(openAt()).toBe("Answer the drop at 0:28:30"));
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 1710, to: 1712 }]));
  });

  it("selecting a song shows the song map tools, with Back to drops", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(screen.getByTestId("songs-row")).getByRole("button", { name: /^Song 1, / }));
    const side = await screen.findByRole("region", { name: "Song map details" });
    expect(within(side).getByRole("heading", { level: 2 })).toHaveTextContent("Song 1");
    expect(screen.queryByRole("region", { name: "Drops" })).toBeNull();
    fireEvent.click(within(side).getByRole("button", { name: "Back to drops" }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });

  it("Song map summary (⋯) shows today's summary in the panel's place, with Back to drops", async () => {
    renderScreen();
    await loaded();
    await userEvent.click(within(await actions()).getByRole("menuitem", { name: "Song map summary" }));
    const side = await screen.findByRole("region", { name: "Song map details" });
    expect(within(side).getByRole("heading", { level: 2 })).toHaveTextContent("Song map");
    fireEvent.click(within(side).getByRole("button", { name: "Back to drops" }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });

  it("no analysis yet: the panel says so plainly, nothing crashes", async () => {
    a.getAnalysis.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByRole("region", { name: "Drops" })).toHaveTextContent("Loading the music analysis…");
    expect(within(panel()).queryByRole("list")).toBeNull();
    expect(strip()).toHaveTextContent("Analysing the music");
  });

  it("analysis running shows its progress in place of the cards", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.4 });
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Analysing the music… 40%"));
    expect(within(panel()).queryByRole("list")).toBeNull();
    expect(primaries()).toHaveLength(0);
  });

  it("queued, offline and no beats read plainly", async () => {
    a.getAnalysis.mockResolvedValue({ status: "pending", job_id: "a1", progress: 0 });
    const v = renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Music analysis is queued."));
    v.unmount();
    a.getAnalysis.mockResolvedValue({ status: "pending", detail: "master_offline" });
    a.getProject.mockResolvedValue(withMaster({ master_offline: true }));
    const v2 = renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Connect the master's drive to analyse the music."));
    v2.unmount();
    a.getProject.mockResolvedValue(withMaster());
    a.getAnalysis.mockResolvedValue(ready({ grid: { beats: [], tempo: [], unsure: [], repaired: [], contested: [], shifted: [] } }));
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("No steady beat found in this master."));
    expect(within(panel()).queryByRole("list")).toBeNull();
  });

  it("failed: Try again starts the analysis again", async () => {
    a.getAnalysis.mockResolvedValue({ status: "failed", job_id: "a1", detail: "boom" });
    a.reanalyze.mockResolvedValue({ status: "pending", job_id: "a2", progress: 0 } as never);
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Music analysis failed."));
    fireEvent.click(btn("Try again"));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalled());
  });

  it("the engine away: the answers are disabled with the reason; hearing still works; keys say why", async () => {
    renderScreen();
    await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    await waitFor(() => expect(within(answers()).getByRole("button", { name: /^Keep/ })).toBeDisabled());
    for (const n of [/^Not a drop/, "1 bar earlier", "1 bar later"]) expect(within(answers()).getByRole("button", { name: n })).toBeDisabled();
    expect(btn(/^＋ Mark drop/)).toBeDisabled();
    expect(panel()).toHaveTextContent("Reconnecting to the engine…");
    expect(card("0:13:30")).toBeEnabled(); // hearing still works
    key("y", { code: "KeyY" });
    await waitFor(() => expect(screen.getByTestId("song-map-live")).toHaveTextContent("Reconnecting to the engine…"));
    key("ArrowRight", { altKey: true });
    key("d", { code: "KeyD" });
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Drops strip and tour", () => {
  it("shows the counts; Continue to Cuts is plain and enabled while anything is left", async () => {
    renderScreen();
    await loaded();
    expect(within(strip()).getByText("0 of 3 drops confirmed · 1 maybe to check")).toBeInTheDocument();
    const go = within(strip()).getByRole("button", { name: "Continue to Cuts" });
    expect(go).toBeEnabled();
    expect(go).not.toHaveClass("primary");
    // the step nav's count comes from the screen's status a render after the panel: wait for it, not read it
    expect(await screen.findByRole("link", { name: "Drops, 4 to check" })).toBeInTheDocument();
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
  });

  it("done: the strip's button is the one amber, the open card's Keep reads ✓ Kept", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => (allConfirmed(d), setDrop(d, 600, { dismissed: true }))));
    renderScreen();
    await loaded();
    const go = within(strip()).getByRole("button", { name: "Continue to Cuts" });
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
    expect(within(answers()).getByRole("button", { name: /✓ Kept/ })).toBeDisabled();
    expect(screen.queryByRole("link", { name: /^Drops, \d+ to check/ })).toBeNull();
  });

  it("no drops and no maybes: the strip says No drops found and Continue to Cuts is the amber", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderScreen();
    await loaded();
    expect(within(strip()).getByText("No drops found")).toBeInTheDocument();
    const go = within(strip()).getByRole("button", { name: "Continue to Cuts" });
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
  });

  it("the tour opens once on a first visit (the cards, Play through, Missed one?, the strip) and is in Help", async () => {
    localStorage.removeItem("setcut:tour:drops");
    renderScreen();
    const first = await screen.findByRole("dialog", { name: "Every drop, one card each" });
    expect(first).toHaveTextContent("1 of 4");
    for (const name of ["Play through", "Missed one?", "When every drop is set"]) {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Next" }));
      expect(await screen.findByRole("dialog", { name })).toBeInTheDocument();
    }
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    expect(localStorage.getItem("setcut:tour:drops")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Drops tour" }));
    expect(await screen.findByRole("dialog", { name: "Every drop, one card each" })).toBeInTheDocument();
  });
});

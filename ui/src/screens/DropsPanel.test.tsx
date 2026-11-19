import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisView, EffectiveDrop, EngineEvent, Project } from "../api/types";
import { analysisData, drop, ready } from "../test/analysisFixtures";
import { media, project, seeStepTours } from "../test/fixtures";
import { toggleView } from "../test/viewMenu";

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
const tab = (name: RegExp) => within(panel()).getByRole("tab", { name });
const strip = () => screen.getByRole("region", { name: "Next step" });
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const primaries = () => document.querySelectorAll(".btn.primary");
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });
const loaded = async () => {
  await screen.findByRole("tab", { name: /^Found/ });
};
const btn = (name: string | RegExp) => within(panel()).getByRole("button", { name });

describe("Drops panel: Found", () => {
  it("shows the three tabs with their counts, starts on Found at the first unconfirmed drop; one amber", async () => {
    renderScreen();
    await loaded();
    expect(tab(/^Found/)).toHaveTextContent("Found0 of 3 confirmed");
    expect(tab(/^Maybe/)).toHaveTextContent("Maybe1 of 1 left");
    expect(tab(/^Missed one\?/)).toHaveTextContent("Missed one?add your own");
    expect(tab(/^Found/)).toHaveAttribute("aria-selected", "true");
    expect(panel()).toHaveTextContent("Drop 1 of 3");
    expect(panel()).toHaveTextContent("0:06:50 · Song 1");
    expect(panel()).not.toHaveTextContent("Not sure:"); // a sure drop has no chip
    expect(btn(/▶ Hear it, from 2 bars before/)).toBeInTheDocument();
    expect(panel()).toHaveTextContent("Does the drop hit here?");
    for (const n of ["◂ 1 bar earlier", "1 bar later ▸", "Not a drop, remove it"]) expect(btn(n)).toBeInTheDocument();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("✓ Yes, it's right — next");
    const list = within(panel()).getByRole("list", { name: "Found drops" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual(["10:06:50Found", "20:13:30Needs a listen", "30:28:30Needs a listen"]);
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    expect(panel()).toHaveTextContent("‹ › or [ ] flip through · Y yes · D add a drop at the playhead");
  });

  it("‹ › flip (wrapping) and seek the playhead to the drop, selecting it, without playing", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn("Next drop"));
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 2 of 3"));
    expect(playheadAt()).toBe(810);
    expect(panel()).toHaveTextContent("Not sure: MultiCut's timing is a guess");
    expect(screen.getByRole("button", { name: /^Drop 2, Song 1/ })).toHaveClass("selected");
    fireEvent.click(btn("Previous drop"));
    fireEvent.click(btn("Previous drop"));
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 3 of 3"));
    expect(playheadAt()).toBe(1710);
    expect(play).not.toHaveBeenCalled();
  });

  it("the unclear-beat chip comes first", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { beat_unsure: true, timed: false })));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("Not sure: the beat is unclear just before it");
    expect(panel()).not.toHaveTextContent("timing is a guess");
  });

  it("▶ Hear it plays from 2 bars before", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn(/▶ Hear it/));
    expect(playheadAt()).toBe(406);
    expect(play).toHaveBeenCalled();
  });

  it("Yes confirms (confirm_drop) and moves on to the next unconfirmed drop, wrapping", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 810, { confirmed: true })));
    a.patchOverrides.mockResolvedValue(answer((d) => (setDrop(d, 810, { confirmed: true }), setDrop(d, 1710, { confirmed: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(btn("Next drop"));
    fireEvent.click(btn("Next drop"));
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 3 of 3"));
    fireEvent.click(btn("✓ Yes, it's right — next"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "confirm_drop", t: 1710 }]));
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 1 of 3")); // 810 is confirmed: on to 410
    expect(playheadAt()).toBe(410);
    expect(tab(/^Found/)).toHaveTextContent("2 of 3 confirmed");
  });

  it("the last one confirmed: it stays and says so; Maybe left is the next amber", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => (setDrop(d, 810, { confirmed: true }), setDrop(d, 1710, { confirmed: true }))));
    a.patchOverrides.mockResolvedValue(answer(allConfirmed));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("Drop 1 of 3");
    key("y", { code: "KeyY" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "confirm_drop", t: 410 }]));
    await waitFor(() => expect(panel()).toHaveTextContent("All found drops confirmed."));
    expect(panel()).toHaveTextContent("Drop 1 of 3");
    expect(within(panel()).queryByRole("button", { name: /Yes, it's right/ })).toBeNull();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("Go to Maybe");
    fireEvent.click(primaries()[0]);
    expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true");
  });

  it("1 bar earlier / later move the drop; Not a drop removes it", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn("1 bar later ▸"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 412 }]));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved")); // the engine's answer: back at 410
    fireEvent.click(btn("◂ 1 bar earlier"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 408 }]));
    fireEvent.click(btn("Not a drop, remove it"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 410 }]));
  });

  it("[ ] still step through the drops on the timeline; the panel follows", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight" });
    key("]", { code: "BracketRight" });
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 2 of 3"));
    expect(playheadAt()).toBe(810);
    key("[", { code: "BracketLeft" });
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 1 of 3"));
  });

  it("no found drops: says so, and D is the way to add one", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [drop(600, { visible: false })] }));
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Found/));
    expect(panel()).toHaveTextContent("No drops found. Put the playhead on one and press D, or make a possible drop a drop.");
  });
});

describe("Drops panel: Maybe", () => {
  const maybes = () =>
    answer((d) => {
      d.drops.push(drop(1200, { visible: false, confidence: "high", kind: "full" }), drop(300, { visible: false, confidence: "low", dismissed: true }));
    });

  it("strongest first, counted with the answered ones; flips with ‹ › and ⌥[ ⌥]", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    expect(tab(/^Maybe/)).toHaveTextContent("2 of 3 left");
    expect(panel()).toHaveTextContent("Maybe 2 of 3"); // one answered already: this is the 2nd
    expect(panel()).toHaveTextContent("0:20:00 · Song 2"); // high confidence first
    expect(playheadAt()).toBe(0); // showing a tab moves nothing
    expect(panel()).toHaveTextContent("MultiCut heard a big change here but isn't sure it's a drop. Strongest first.");
    expect(panel()).toHaveTextContent("Is this a drop?");
    expect(btn(/▶ Hear it, from 2 bars before/)).toBeInTheDocument();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("＋ Yes, make it a drop — next");
    expect(btn("No, not a drop — next")).not.toHaveClass("primary");
    expect(panel()).toHaveTextContent("“Not a drop” hides it from this list. You can still find it under View › Suggested drops.");
    expect(panel()).toHaveTextContent("⌥[ ⌥] flip through · Y make it a drop · N not a drop");
    fireEvent.click(btn("Next maybe"));
    await waitFor(() => expect(panel()).toHaveTextContent("Maybe 3 of 3"));
    expect(playheadAt()).toBe(600);
    // Show suggested drops is off: only the selected possible drop is drawn, so the flip shows on the timeline
    const flags = screen.getByTestId("parts-row").querySelectorAll(".drop-flag.possible");
    expect([...flags].map((f) => (f as HTMLElement).dataset.t)).toEqual(["600"]);
    expect(flags[0]).toHaveClass("selected");
    // on the Drops step ⌥[ ⌥] walk the Maybe list like ‹ ›: strongest first, never the dismissed one at 300
    key("[", { code: "BracketLeft", altKey: true });
    await waitFor(() => expect(panel()).toHaveTextContent("Maybe 2 of 3"));
    expect(playheadAt()).toBe(1200);
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(panel()).toHaveTextContent("Maybe 3 of 3"));
    expect(playheadAt()).toBe(600);
    key("]", { code: "BracketRight", altKey: true }); // wraps
    await waitFor(() => expect(panel()).toHaveTextContent("Maybe 2 of 3"));
    expect(playheadAt()).toBe(1200);
  });

  it("⌥] on Found jumps to the Maybe tab at that possible drop", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true"));
    expect(panel()).toHaveTextContent("Maybe 1 of 1");
  });

  it("Yes makes it a drop with its time confirmed (one step) and moves to the next maybe; Y does the same", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    fireEvent.click(btn("＋ Yes, make it a drop — next"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 }]));
    await waitFor(() => expect(playheadAt()).toBe(600));
    expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true");
    key("y", { code: "KeyY" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "promote_drop", t: 600 }, { op: "confirm_drop", t: 600 }]));
  });

  it("No marks it not a drop and moves on; the last one says No maybes left", async () => {
    a.patchOverrides.mockResolvedValue(answer((d) => setDrop(d, 600, { dismissed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    key("n", { code: "KeyN" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "dismiss_possible", t: 600 }]));
    await waitFor(() => expect(panel()).toHaveTextContent("No maybes left."));
    expect(tab(/^Maybe/)).toHaveTextContent("0 of 1 left");
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("Go to Found");
  });

  it("Review Focus 2: Not a drop, then ⌘Z: it is back on the Maybe list", async () => {
    const dismissed = answer((d) => {
      setDrop(d, 600, { dismissed: true });
      d.overrides.drops_dismissed = [{ t: 600, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(dismissed).mockResolvedValueOnce(ready());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    fireEvent.click(btn("No, not a drop — next"));
    await waitFor(() => expect(panel()).toHaveTextContent("No maybes left."));
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_dismissed: [] }) }]);
    await waitFor(() => expect(panel()).toHaveTextContent("Maybe 1 of 1"));
    expect(tab(/^Maybe/)).toHaveTextContent("1 of 1 left");
  });

  it("Review Focus 2: a dismissal the engine still applies after a re-analysis keeps it off the list", async () => {
    a.getAnalysis.mockResolvedValue(
      answer((d) => {
        setDrop(d, 600, { t: 600.02, anchor_t: 600.02, dismissed: true });
        d.overrides.drops_dismissed = [{ t: 600, orphaned: false }];
      }),
    );
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    expect(panel()).toHaveTextContent("No maybes left.");
    expect(tab(/^Maybe/)).toHaveTextContent("0 of 1 left");
  });
});

describe("Drops panel: likelihood and answering at once", () => {
  // scores as the engine gives them: full high 0.95 (likely), bass only 0.5 (could be), kick only 0.2 (unlikely)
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

  it("most likely first, with a chip that says how likely and why", async () => {
    a.getAnalysis.mockResolvedValue(scored());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    expect(panel()).toHaveTextContent("0:21:40 · Song 2"); // 0.75 before 0.7
    expect(panel()).toHaveTextContent("Likely a drop · the kick and bass come back.");
    fireEvent.click(btn("Next maybe"));
    await waitFor(() => expect(panel()).toHaveTextContent("0:20:00"));
    fireEvent.click(btn("Next maybe"));
    await waitFor(() => expect(panel()).toHaveTextContent("Could be · the bass comes back, the kick doesn't."));
  });

  it("makes the likely ones drops in one step, and marks the unlikely ones not drops in one step", async () => {
    a.getAnalysis.mockResolvedValue(scored());
    a.patchOverrides.mockResolvedValue(scored()); // the engine's answer is not under test: the list stays
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    expect(panel()).toHaveTextContent("Answer them all at once");
    fireEvent.click(btn("Make the 2 likely ones drops"));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenCalledWith("p1", [
        { op: "promote_drop", t: 1300 }, { op: "confirm_drop", t: 1300 },
        { op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 },
      ]),
    );
    fireEvent.click(btn("Mark the 2 unlikely ones not drops"));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "dismiss_possible", t: 600 }, { op: "dismiss_possible", t: 1500 }]),
    );
  });

  it("offers no batch for a single likely or unlikely one, and none without scores", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    expect(panel()).not.toHaveTextContent("Answer them all at once");
    expect(panel()).toHaveTextContent("MultiCut heard a big change here but isn't sure it's a drop.");
  });
});

describe("Drops panel: Watch every drop", () => {
  it("plays each found drop from 2 bars before; Stop watching ends it", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn(/▶ Watch every drop \(\d+\)/));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(btn("■ Stop watching")).toBeInTheDocument();
    fireEvent.click(btn("■ Stop watching"));
    await waitFor(() => expect(btn(/▶ Watch every drop/)).toBeInTheDocument());
  });
});

describe("Drops panel: Missed one?", () => {
  const withMissed = () =>
    ready({ missed: [{ t: 722, bar: 357, song_id: "s1" }, { t: 1302, bar: 647, song_id: "s2" }] });

  it("lists where the bass gets big; ▶ plays from 2 bars before; skip and Drop here at the nearest bar", async () => {
    a.getAnalysis.mockResolvedValue(withMissed());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    expect(panel()).toHaveTextContent("Add a drop MultiCut missed");
    expect(panel()).toHaveTextContent("Skip through the set and listen. When a drop hits, mark it. It snaps to the nearest bar.");
    const list = within(panel()).getByRole("list", { name: "Where the bass gets big with no drop marked" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual(["0:12:02Song 1 · bass jumps▶", "0:21:42Song 2 · bass jumps▶"]);
    fireEvent.click(rows[0]);
    expect(playheadAt()).toBe(718);
    expect(play).toHaveBeenCalled();
    expect(btn("❚❚ Pause")).toBeInTheDocument();
    fireEvent.click(btn("❚❚ Pause"));
    expect(await within(panel()).findByRole("button", { name: "▶ Play" })).toBeInTheDocument();
    fireEvent.click(btn("8 bars ▸"));
    expect(playheadAt()).toBe(734);
    fireEvent.click(btn("◂ 8 bars"));
    fireEvent.click(btn("◂ 8 bars"));
    expect(playheadAt()).toBe(702);
    expect(primaries()).toHaveLength(1);
    const here = btn(/^＋ Drop here \(D\)/);
    expect(primaries()[0]).toBe(here);
    expect(here).toHaveTextContent("＋ Drop here (D) · 0:11:42");
    fireEvent.click(here);
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 702 }, { op: "confirm_drop", t: 702 }]));
    expect(panel()).toHaveTextContent("Or play the set from anywhere and press D the moment a drop hits.");
    expect(panel()).toHaveTextContent("When every drop is set: Drops done: continue to Cuts in the bar above.");
  });

  it("Review Focus 4: no low-band data: only the skip buttons and D", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    expect(within(panel()).queryByRole("list")).toBeNull();
    expect(panel()).not.toHaveTextContent("Where the bass gets big");
    for (const n of ["◂ 8 bars", "▶ Play", "8 bars ▸"]) expect(btn(n)).toBeInTheDocument();
    expect(btn(/^＋ Drop here \(D\)/)).toBeInTheDocument();
    key("d", { code: "KeyD" }); // D adds at the playhead (on the Drops step, confirmed)
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
  });

  it("Y on Missed one? adds a drop at the playhead too", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    key("y", { code: "KeyY" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
  });
});

describe("Drops panel: keys, tabs, states", () => {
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

  it("remembers the last tab per project; defaults to Maybe once every found drop is confirmed", async () => {
    const v1 = renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    v1.unmount();
    const v2 = renderScreen();
    await loaded();
    expect(tab(/^Missed one\?/)).toHaveAttribute("aria-selected", "true");
    v2.unmount();
    localStorage.removeItem("setcut:drops-tab:p1");
    a.getAnalysis.mockResolvedValue(answer(allConfirmed));
    renderScreen();
    await loaded();
    expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true");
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

  it("Review Focus 4: no analysis yet: the panel says so plainly, nothing crashes", async () => {
    a.getAnalysis.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByRole("region", { name: "Drops" })).toHaveTextContent("Loading the music analysis…");
    expect(within(panel()).queryByRole("tab")).toBeNull();
    expect(strip()).toHaveTextContent("The drops show here once the music is analysed.");
  });

  it("Review Focus 4: analysis running shows its progress in place of the tabs", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.4 });
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Analysing the music… 40%"));
    expect(within(panel()).queryByRole("tab")).toBeNull();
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
    await waitFor(() => expect(panel()).toHaveTextContent("Connect the drive with the master audio to analyse the music."));
    v2.unmount();
    a.getProject.mockResolvedValue(withMaster());
    a.getAnalysis.mockResolvedValue(ready({ grid: { beats: [], tempo: [], unsure: [], repaired: [], contested: [], shifted: [] } }));
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("No steady beat found in this master."));
    expect(within(panel()).queryByRole("tab")).toBeNull();
  });

  it("failed: Try again starts the analysis again", async () => {
    a.getAnalysis.mockResolvedValue({ status: "failed", job_id: "a1", detail: "boom" });
    a.reanalyze.mockResolvedValue({ status: "pending", job_id: "a2", progress: 0 } as never);
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Music analysis failed."));
    fireEvent.click(btn("Try again"));
    await waitFor(() => expect(a.reanalyze).toHaveBeenCalled());
  });
});

describe("Drops strip and tour", () => {
  it("shows the counts; Continue to Cuts is plain and enabled while anything is left", async () => {
    renderScreen();
    await loaded();
    expect(strip()).toHaveTextContent("The cuts already follow these drops. Check them so every cut lands right.");
    expect(strip()).toHaveTextContent("Found: 0 of 3 confirmed · Maybe: 1 of 1 left to check · Missed any? Add your own.");
    const go = within(strip()).getByRole("button", { name: "Continue to Cuts" });
    expect(go).toBeEnabled();
    expect(go).not.toHaveClass("primary");
    // the step nav's count comes from the screen's status a render after the panel: wait for it, not read it
    expect(await screen.findByRole("link", { name: "Drops, 4 to check" })).toBeInTheDocument();
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
  });

  it("done: the strip's button is the one amber and the panel's yes buttons are gone", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => (allConfirmed(d), setDrop(d, 600, { dismissed: true }))));
    renderScreen();
    await loaded();
    expect(tab(/^Missed one\?/)).toHaveAttribute("aria-selected", "true");
    const go = within(strip()).getByRole("button", { name: "Drops done: continue to Cuts" });
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
    expect(btn(/^＋ Drop here \(D\)/)).not.toHaveClass("primary"); // still there to add one
    fireEvent.click(tab(/^Found/));
    expect(within(panel()).queryByRole("button", { name: /Yes, it's right/ })).toBeNull();
    expect(panel()).toHaveTextContent("All found drops confirmed.");
    fireEvent.click(tab(/^Maybe/));
    expect(within(panel()).queryByRole("button", { name: /Yes, make it a drop/ })).toBeNull();
    expect(primaries()).toHaveLength(1);
    expect(screen.queryByRole("link", { name: /^Drops, \d+ to check/ })).toBeNull();
  });

  it("the tour opens once on a first visit (Found, Maybe, Missed one?, the strip) and is in Help", async () => {
    localStorage.removeItem("setcut:tour:drops");
    renderScreen();
    const card = await screen.findByRole("dialog", { name: "Found" });
    expect(card).toHaveTextContent("1 of 4");
    for (const name of ["Maybe", "Missed one?", "When every drop is set"]) {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Next" }));
      expect(await screen.findByRole("dialog", { name })).toBeInTheDocument();
    }
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    expect(localStorage.getItem("setcut:tour:drops")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Drops tour" }));
    expect(await screen.findByRole("dialog", { name: "Found" })).toBeInTheDocument();
  });
});

describe("Drops panel: fix round 1", () => {
  it("D on Missed one? adds at the playhead, never promotes a maybe left selected; opening the tab clears it", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    fireEvent.click(btn("Next maybe")); // the walk selects the possible drop at 600
    await waitFor(() => expect(playheadAt()).toBe(600));
    expect(screen.getByTestId("parts-row").querySelector(".drop-flag.possible.selected")).not.toBeNull();
    fireEvent.click(tab(/^Missed one\?/));
    await waitFor(() => expect(screen.getByTestId("parts-row").querySelector(".drop-flag.possible.selected")).toBeNull());
    fireEvent.click(btn("8 bars ▸"));
    expect(playheadAt()).toBe(616);
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 616 }, { op: "confirm_drop", t: 616 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("D on Maybe is Y: makes it a drop with its time confirmed", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 600 }, { op: "confirm_drop", t: 600 }]));
  });

  it("the last maybe answered yes: it stays on Maybe and says No maybes left.", async () => {
    a.patchOverrides.mockResolvedValue(answer((d) => setDrop(d, 600, { visible: true, promoted: true, confirmed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    fireEvent.click(btn("Next maybe")); // selected on the timeline too
    fireEvent.click(btn("＋ Yes, make it a drop — next"));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved"));
    expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true");
    expect(panel()).toHaveTextContent("No maybes left.");
  });

  it("an off-bar drop: Yes snaps it to the nearest bar line and confirms it, one step", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { t: 410.6, off_downbeat: true })));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("Drop 1 of 3");
    fireEvent.click(btn("✓ Yes, it's right — next"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410.6, to: 410 }, { op: "confirm_drop", t: 410 }]));
  });

  it("an off-bar drop whose bar line is taken: no Yes, it says to move it first", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => d.drops.push(drop(1709.4, { off_downbeat: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(within(within(panel()).getByRole("list", { name: "Found drops" })).getAllByRole("button")[2]); // 1709.4, beside 1710
    await waitFor(() => expect(panel()).toHaveTextContent("Drop 3 of 4"));
    expect(panel()).toHaveTextContent("This drop is off the beat grid. Move it a bar earlier or later first.");
    expect(within(panel()).queryByRole("button", { name: /Yes, it's right/ })).toBeNull();
    key("y", { code: "KeyY" });
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("N on Found and Missed one? is left alone (not prevented)", async () => {
    renderScreen();
    await loaded();
    expect(fireEvent.keyDown(window, { key: "n", code: "KeyN" })).toBe(true);
    fireEvent.click(tab(/^Missed one\?/));
    expect(fireEvent.keyDown(window, { key: "n", code: "KeyN" })).toBe(true);
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("Song map summary shows today's summary in the panel's place, with Back to drops", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn("Song map summary"));
    const side = await screen.findByRole("region", { name: "Song map details" });
    expect(within(side).getByRole("heading", { level: 2 })).toHaveTextContent("Song map");
    expect(within(side).getByRole("list", { name: "To check" })).toBeInTheDocument();
    fireEvent.click(within(side).getByRole("button", { name: "Back to drops" }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });
});

describe("Drops panel: final review", () => {
  const maybes = () =>
    answer((d) => {
      d.drops.push(drop(1200, { visible: false, confidence: "high", kind: "full" }), drop(300, { visible: false, confidence: "low", dismissed: true }));
    });
  const possibleFlags = () => [...screen.getByTestId("parts-row").querySelectorAll(".drop-flag.possible")].map((f) => (f as HTMLElement).dataset.t);

  it("⌥] from Missed one? goes to the Maybe tab at the strongest maybe; ⌥[ wraps to the weakest", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    key("[", { code: "BracketLeft", altKey: true });
    await waitFor(() => expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true"));
    expect(panel()).toHaveTextContent("Maybe 3 of 3");
    expect(playheadAt()).toBe(600);
  });

  it("⌥] from Found or Missed one? starts at the strongest maybe, not the second", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => {
      d.drops.push(drop(1200, { visible: false, confidence: "high", kind: "full" }), drop(900, { visible: false, confidence: "medium" }), drop(300, { visible: false, confidence: "low", dismissed: true }));
    }));
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Missed one\?/));
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true"));
    expect(panel()).toHaveTextContent("0:20:00"); // the strongest left (high), not the medium one at 15:00
    expect(playheadAt()).toBe(1200);
  });

  it("a dismissed drop selected on the timeline is the one shown: It's a drop after all makes it a confirmed drop", async () => {
    a.getAnalysis.mockResolvedValue(maybes());
    renderScreen();
    await loaded();
    toggleView(/^Suggested drops/);
    const flag = screen.getByTestId("parts-row").querySelector('.drop-flag.possible[data-t="300"]') as HTMLElement;
    fireEvent.click(flag);
    await waitFor(() => expect(panel()).toHaveTextContent("Marked not a drop"));
    expect(tab(/^Maybe/)).toHaveAttribute("aria-selected", "true");
    expect(panel()).toHaveTextContent("0:05:00");
    expect(panel()).not.toHaveTextContent("Is this a drop?");
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toHaveTextContent("＋ It's a drop after all");
    key("n", { code: "KeyN" }); // already not a drop: N does nothing here
    fireEvent.click(primaries()[0]);
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 300 }, { op: "confirm_drop", t: 300 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("adding a drop on the Drops step confirms it in the same PATCH: done stays done", async () => {
    const doneMap = (d: AnalysisData) => (allConfirmed(d), setDrop(d, 600, { dismissed: true }));
    a.getAnalysis.mockResolvedValue(answer(doneMap));
    a.patchOverrides.mockResolvedValue(answer((d) => (doneMap(d), d.drops.push(drop(1300, { source: "user", confirmed: true })))));
    renderScreen();
    await loaded();
    expect(within(strip()).getByRole("button", { name: "Drops done: continue to Cuts" })).toHaveClass("primary");
    fireEvent.click(btn("8 bars ▸")); // 10 → 26
    fireEvent.click(btn(/^＋ Drop here \(D\)/));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 26 }, { op: "confirm_drop", t: 26 }]));
    await waitFor(() => expect(tab(/^Found/)).toHaveTextContent("4 of 4 confirmed"));
    expect(within(strip()).getByRole("button", { name: "Drops done: continue to Cuts" })).toHaveClass("primary");
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("D on Found adds a confirmed drop at the playhead too", async () => {
    renderScreen();
    await loaded();
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
  });

  it("the engine away: the panel's changes are disabled with the reason; hearing still works", async () => {
    renderScreen();
    await loaded();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    await waitFor(() => expect(btn("✓ Yes, it's right — next")).toBeDisabled());
    for (const n of ["◂ 1 bar earlier", "1 bar later ▸", "Not a drop, remove it"]) expect(btn(n)).toBeDisabled();
    expect(panel()).toHaveTextContent("Reconnecting to the engine…");
    expect(btn(/▶ Hear it/)).toBeEnabled();
    key("y", { code: "KeyY" });
    await waitFor(() => expect(screen.getByTestId("song-map-live")).toHaveTextContent("Reconnecting to the engine…"));
    fireEvent.click(tab(/^Maybe/));
    expect(btn("＋ Yes, make it a drop — next")).toBeDisabled();
    expect(btn("No, not a drop — next")).toBeDisabled();
    fireEvent.click(tab(/^Missed one\?/));
    expect(btn(/^＋ Drop here \(D\)/)).toBeDisabled();
    expect(btn("8 bars ▸")).toBeEnabled();
    expect(panel()).toHaveTextContent("Reconnecting to the engine…");
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("no drops and no maybes: the strip says No drops found. and Continue to Cuts is the amber", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderScreen();
    await loaded();
    expect(strip()).toHaveTextContent("No drops found.");
    expect(strip()).toHaveTextContent("Missed any? Add your own.");
    expect(strip()).not.toHaveTextContent("The cuts already follow these drops");
    const go = within(strip()).getByRole("button", { name: "Continue to Cuts" });
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
    expect(tab(/^Missed one\?/)).toHaveAttribute("aria-selected", "true");
  });

  it("dismissing the last maybe clears the selection: no dismissed drop is drawn", async () => {
    a.patchOverrides.mockResolvedValue(answer((d) => setDrop(d, 600, { dismissed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(tab(/^Maybe/));
    fireEvent.click(btn("Next maybe")); // selects the one possible drop at 600: it is drawn
    await waitFor(() => expect(possibleFlags()).toEqual(["600"]));
    fireEvent.click(btn("No, not a drop — next"));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved"));
    expect(panel()).toHaveTextContent("No maybes left.");
    expect(possibleFlags()).toEqual([]);
  });

  it("the tabs' accessible names read their counts", async () => {
    renderScreen();
    await loaded();
    expect(within(panel()).getByRole("tab", { name: "Found, 0 of 3 confirmed" })).toBeInTheDocument();
    expect(within(panel()).getByRole("tab", { name: "Maybe, 1 of 1 left" })).toBeInTheDocument();
    expect(within(panel()).getByRole("tab", { name: "Missed one?, add your own" })).toBeInTheDocument();
  });
});

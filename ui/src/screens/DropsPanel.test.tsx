import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisView, EffectiveDrop, EngineEvent, Project } from "../api/types";
import { FX } from "../lib/fxFixture";
import { analysisData, drop, ready } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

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

import { api, ApiError, subscribe } from "../api/client";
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
  localStorage.setItem("boothsync:tour:drops", "1"); // the tour has its own tests below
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
/** the way forward, at the app bar's right */
const next = () => screen.getByRole("button", { name: "Next: Cuts" });
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const primaries = () => document.querySelectorAll(".btn.primary");
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });
const list = () => within(panel()).getByRole("list", { name: "Drops" });
const loaded = async () => {
  // the drop list, or (every drop checked) its rows; or the line that says there are none
  const p = await screen.findByRole("region", { name: "Drops" });
  await waitFor(() => expect(p.querySelector('.drops-cards, .ui-sum') ?? /No drops yet/.exec(p.textContent)).not.toBeNull());
};
const btn = (name: string | RegExp) => within(panel()).getByRole("button", { name });
const cards = () => within(list()).getAllByRole("button", { name: /^Drop at / });
/** the card at `time` ("6:50") */
const card = (time: string) => within(list()).getByRole("button", { name: new RegExp(`^Drop at ${time}`) });
const answers = () => within(panel()).getByRole("group", { name: /^Is the drop at / });
const openAt = () => answers().getAttribute("aria-label");
const yesBtn = () => within(answers()).getByRole("button", { name: /^Yes/ });
const noBtn = () => within(answers()).getByRole("button", { name: /^No\b/ });
const suggestions = () => within(panel()).queryByRole("list", { name: "Anything missed?" });
const sugCards = () => within(suggestions()!).getAllByRole("button", { name: /^Possible drop at / });
const sugAnswers = () => within(panel()).getByRole("group", { name: /^Is \S+ a drop\?$/ });
const toastRegion = () => document.querySelector(".toast-region") as HTMLElement;
const actions = async () => {
  await userEvent.click(within(panel()).getByRole("button", { name: "Drops actions" }));
  return screen.findByRole("menu");
};

describe("Drops panel: is it a drop?", () => {
  it("one card per found drop, in time order, with its frame; the first not checked is open; Yes is the one accent", async () => {
    renderScreen();
    await loaded();
    expect(within(panel()).getByRole("heading", { name: "Drops" })).toBeInTheDocument();
    expect(panel()).toHaveTextContent("0 of 3 checked");
    expect(cards().map((c) => c.getAttribute("aria-label"))).toEqual([
      "Drop at 6:50, Song 1, not checked yet",
      "Drop at 13:30, Song 1, not checked yet",
      "Drop at 28:30, Song 2, not checked yet",
    ]); // the maybe at 10:00 waits for the suggestions
    expect(cards()[0].querySelector("img")).toHaveAttribute("src", "/api/projects/p1/frame?t=410.50");
    expect(cards()[0]).toHaveAttribute("aria-current", "true");
    expect(openAt()).toBe("Is the drop at 6:50 a drop?");
    expect(answers()).toHaveTextContent("Is this a drop?");
    // two plain words, not a ◀ bar ▶ stepper
    for (const n of ["Earlier", "Later"]) expect(within(answers()).getByRole("button", { name: n })).toHaveTextContent(n);
    expect(within(answers()).queryByText("◀")).toBeNull();
    expect(noBtn()).toBeInTheDocument();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(yesBtn());
    expect(next()).not.toHaveClass("primary");
  });

  it("clicking a card selects it on the song map and plays it from 2 bars before", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(card("13:30"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    expect(playheadAt()).toBe(806);
    expect(play).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Drop 2, Song 1/ })).toHaveClass("selected");
  });

  it("Yes saves it (confirm_drop) and opens the next not checked, wrapping", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 810, { confirmed: true })));
    a.patchOverrides.mockResolvedValue(answer((d) => (setDrop(d, 810, { confirmed: true }), setDrop(d, 1710, { confirmed: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(card("28:30"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 28:30 a drop?"));
    fireEvent.click(yesBtn());
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "confirm_drop", t: 1710 }]));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 6:50 a drop?")); // wraps past the checked 810
    expect(playheadAt()).toBe(410);
  });

  it("a checked drop has a check on Yes, can't be said yes to again, and can still be said no to", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { confirmed: true })));
    renderScreen();
    await loaded();
    fireEvent.click(card("6:50"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 6:50 a drop?"));
    expect(yesBtn().querySelector("svg")).not.toBeNull();
    expect(yesBtn()).toBeDisabled();
    expect(noBtn()).toBeEnabled();
    expect(cards()[0]).toHaveAccessibleName("Drop at 6:50, Song 1, checked");
  });

  it("No removes it, with a toast in the corner whose Undo brings it back", async () => {
    const removed = answer((d) => {
      d.drops = d.drops.filter((x) => x.t !== 410);
      d.overrides.drops_removed = [{ t: 410, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(removed).mockResolvedValueOnce(ready());
    renderScreen();
    await loaded();
    fireEvent.click(noBtn());
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "remove_drop", t: 410 }]));
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Drop at 6:50/ })).toBeNull());
    expect(within(toastRegion()).getByText("Drop at 6:50 removed")).toBeInTheDocument();
    expect(panel()).not.toHaveTextContent("removed"); // nothing sits over the cards
    fireEvent.click(within(toastRegion()).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_removed: [] }) }]);
    await waitFor(() => expect(card("6:50")).toBeInTheDocument());
  });

  it("the removal's toast goes as soon as another change is made, so its Undo never takes back something else", async () => {
    const removed = answer((d) => {
      d.drops = d.drops.filter((x) => x.t !== 410);
      d.overrides.drops_removed = [{ t: 410, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(removed).mockResolvedValue(removed);
    renderScreen();
    await loaded();
    fireEvent.click(noBtn());
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Drop at 6:50/ })).toBeNull());
    expect(within(toastRegion()).getByText("Drop at 6:50 removed")).toBeInTheDocument();
    // another change from the panel (a bar move on the next drop): the toast is for the removal only
    fireEvent.click(within(answers()).getByRole("button", { name: "Later" }));
    expect(within(toastRegion()).queryByText("Drop at 6:50 removed")).toBeNull();
    expect(within(toastRegion()).queryByRole("button", { name: "Undo" })).toBeNull();
    await quiet();
  });

  it("an answer that wasn't saved: back to that drop, the message names it, and it can be discarded", async () => {
    a.patchOverrides.mockRejectedValueOnce(new ApiError(500, "http_500", ""));
    renderScreen();
    await loaded();
    fireEvent.click(noBtn());
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(again.closest(".save-state")).toHaveTextContent("Drop at 6:50 not saved.");
    expect(openAt()).toBe("Is the drop at 6:50 a drop?");
    await waitFor(() => expect(within(toastRegion()).queryByText("Drop at 6:50 removed")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Discard" })).toBeNull());
    a.patchOverrides.mockResolvedValue(ready());
    fireEvent.click(yesBtn());
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "confirm_drop", t: 410 }]));
  });

  it("No, then ⌘Z: the drop is back", async () => {
    const removed = answer((d) => {
      d.drops = d.drops.filter((x) => x.t !== 810);
      d.overrides.drops_removed = [{ t: 810, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(removed).mockResolvedValueOnce(ready());
    renderScreen();
    await loaded();
    fireEvent.click(card("13:30"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    key("n", { code: "KeyN" });
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Drop at 13:30/ })).toBeNull());
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(card("13:30")).toBeInTheDocument());
  });

  it("the bar buttons move the drop and say nothing", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(answers()).getByRole("button", { name: "Later" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 412 }]));
    await waitFor(() => expect(screen.getByTestId("song-map-head")).toHaveTextContent("Saved")); // the engine's answer: back at 410
    fireEvent.click(within(answers()).getByRole("button", { name: "Earlier" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 410, to: 408 }]));
    expect(toastRegion()).toBeEmptyDOMElement();
  });

  it("[ ] still step through the drops on the timeline; the open card follows", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight" });
    key("]", { code: "BracketRight" });
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    expect(playheadAt()).toBe(810);
    key("[", { code: "BracketLeft" });
    await waitFor(() => expect(openAt()).toBe("Is the drop at 6:50 a drop?"));
  });

  it("no drops: says so, and Mark drop is the way to add one", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("No drops yet. Press D on one.");
    expect(within(panel()).queryByRole("button", { name: /Play through/ })).toBeNull();
    expect(btn(/^Mark drop/)).toBeInTheDocument();
  });

  it("an off-bar drop: Yes snaps it to the nearest bar line and confirms it, one step", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => setDrop(d, 410, { t: 410.6, off_downbeat: true })));
    renderScreen();
    await loaded();
    fireEvent.click(yesBtn());
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410.6, to: 410 }, { op: "confirm_drop", t: 410 }]));
  });

  it("an off-bar drop whose bar line is taken: no Yes, it says to move it first; Y does nothing", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => d.drops.push(drop(1709.4, { off_downbeat: true }))));
    renderScreen();
    await loaded();
    fireEvent.click(card("28:29"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 28:29 a drop?"));
    expect(answers()).toHaveTextContent("Off the beat: move it a bar first");
    expect(within(answers()).queryByRole("button", { name: /^Yes/ })).toBeNull();
    key("y", { code: "KeyY" });
    await quiet();
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Drops panel: suggestions, once every drop is checked", () => {
  const checked = (extra: (d: AnalysisData) => void = () => {}) =>
    answer((d) => {
      allConfirmed(d);
      extra(d);
    });

  it("wait until every drop has an answer", async () => {
    renderScreen();
    await loaded();
    expect(suggestions()).toBeNull();
  });

  it("the drops fold to one line; the maybes nobody said no to, the file's passed-over ones and bass jumps follow, most likely first", async () => {
    a.getAnalysis.mockResolvedValue({
      ...checked((d) => {
        setDrop(d, 600, { score: 0.4 });
        d.drops.push(
          drop(1200, { visible: false, score: 0.8 }),
          drop(1300, { visible: false, dismissed: true, from_file: true, score: 0.5 }),
          drop(1400, { visible: false, dismissed: true }), // the user said no
        );
      }),
      missed: [{ t: 722, bar: 357, song_id: "s1" }],
    });
    renderScreen();
    await loaded();
    expect(within(panel()).queryByRole("list", { name: "Drops" })).toBeNull();
    expect(btn("All drops")).toHaveAttribute("aria-expanded", "false");
    expect(btn("All drops")).toHaveAccessibleDescription("3");
    expect(btn("Anything missed?")).toHaveAttribute("aria-expanded", "true");
    expect(btn("Anything missed?")).toHaveAccessibleDescription("4 possible");
    expect(sugCards().map((c) => c.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Possible drop at 20:00", "Possible drop at 21:40", "Possible drop at 10:00", "Possible drop at 12:02",
    ]);
    expect(panel().querySelector(".drops-suggest")).toHaveTextContent("1 of 4");
    expect(sugAnswers()).toHaveAccessibleName("Is 20:00 a drop?");
    expect(sugAnswers()).toHaveTextContent("Is this a drop?");
    // ⌥] ⌥[ walk them from the playhead, as the shortcut sheet says
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 10:00 a drop?"));
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 12:02 a drop?"));
    key("[", { code: "BracketLeft", altKey: true });
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 10:00 a drop?"));
    // Next: Cuts keeps the one accent: Add it is plain
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(next());
  });

  it("a card shows the same time it is named by, never a second later", async () => {
    renderScreen();
    await loaded();
    for (const c of cards()) expect(c).toHaveTextContent(/^Drop at (\S+),/.exec(c.getAttribute("aria-label")!)![1]);
  });

  it("nothing imported: Next: Cuts is off and says what is missing", async () => {
    a.getProject.mockResolvedValue({ ...withMaster(), master_audio: null, cameras: [], sync: {} });
    renderScreen();
    await screen.findByRole("heading", { name: "Nothing imported yet" });
    expect(next()).toBeDisabled();
    expect(next()).toHaveAccessibleDescription("Add the music first");
  });

  it("Add it makes a maybe a confirmed drop and opens the next; Y does the same", async () => {
    const view = { ...checked((d) => d.drops.push(drop(1200, { visible: false, score: 0.8 }))), missed: [{ t: 722, bar: 357, song_id: "s1" }] };
    a.getAnalysis.mockResolvedValue(view);
    a.patchOverrides.mockResolvedValue(view); // not under test: the list stays
    renderScreen();
    await loaded();
    fireEvent.click(within(sugAnswers()).getByRole("button", { name: /^Add it/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 }]));
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 10:00 a drop?"));
    key("y", { code: "KeyY" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "promote_drop", t: 600 }, { op: "confirm_drop", t: 600 }]));
  });

  it("No on a maybe dismisses it, on a bass jump it says not a drop; both stay faded with the answer", async () => {
    const before = { ...checked(), missed: [{ t: 722, bar: 357, song_id: "s1" }] };
    const afterMaybe = { ...checked((d) => setDrop(d, 600, { dismissed: true })), missed: [{ t: 722, bar: 357, song_id: "s1" }] };
    a.getAnalysis.mockResolvedValue(before);
    a.patchOverrides.mockResolvedValueOnce(afterMaybe).mockResolvedValueOnce({ ...afterMaybe, missed: [] });
    renderScreen();
    await loaded();
    expect(sugAnswers()).toHaveAccessibleName("Is 10:00 a drop?");
    key("n", { code: "KeyN" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "dismiss_possible", t: 600 }]));
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 12:02 a drop?"));
    fireEvent.click(within(sugAnswers()).getByRole("button", { name: /^No/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "dismiss_missed", t: 722 }]));
    await waitFor(() => expect(panel()).toHaveTextContent("No more possible drops."));
    expect([...panel().querySelectorAll(".drop-card.answered")].map((e) => e.textContent)).toEqual([
      expect.stringContaining("Not a drop"), expect.stringContaining("Not a drop"),
    ]);
  });

  it("the unlikely ones wait behind Show N unlikely: Y / N walk the rest, and the choice is kept for the project", async () => {
    const view = {
      ...checked((d) => {
        setDrop(d, 600, { score: 0.4 });
        d.drops.push(drop(1200, { visible: false, score: 0.1 }), drop(1300, { visible: false, score: 0.2 }));
      }),
      missed: [{ t: 722, bar: 357, song_id: "s1" }],
    };
    a.getAnalysis.mockResolvedValue(view);
    a.patchOverrides.mockResolvedValue(view); // not under test: the list stays
    const r = renderScreen();
    await loaded();
    const at = () => sugCards().map((c) => c.getAttribute("aria-label")?.split(",")[0]);
    expect(at()).toEqual(["Possible drop at 10:00", "Possible drop at 12:02"]);
    expect(panel().querySelector(".drops-suggest")).toHaveTextContent("1 of 2");
    const more = btn("Show 2 unlikely");
    expect(more).toHaveAttribute("aria-expanded", "false");
    // N answers the open one and moves on within the likely ones only
    key("n", { code: "KeyN" });
    await waitFor(() => expect(sugAnswers()).toHaveAccessibleName("Is 12:02 a drop?"));
    fireEvent.click(more);
    expect(at()).toEqual(["Possible drop at 10:00", "Possible drop at 12:02", "Possible drop at 21:40", "Possible drop at 20:00"]);
    expect(btn("Hide the unlikely")).toHaveAttribute("aria-expanded", "true");
    // kept with the walk: back on the step, the unlikely ones are still shown
    r.unmount();
    renderScreen();
    await loaded();
    expect(sugCards()).toHaveLength(4);
  });

  it("a drop selected on the timeline is the one shown and answered, also once every drop is checked", async () => {
    a.getAnalysis.mockResolvedValue(checked());
    renderScreen();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: /^Drop 2, Song 1/ }));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    key("n", { code: "KeyN" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("Skip the rest closes the row and leaves its count; opening it brings them back", async () => {
    a.getAnalysis.mockResolvedValue(checked());
    renderScreen();
    await loaded();
    fireEvent.click(btn("Skip the rest"));
    expect(suggestions()).toBeNull();
    expect(btn("Anything missed?")).toHaveAccessibleDescription("1 possible");
    fireEvent.click(btn("Anything missed?"));
    expect(suggestions()).not.toBeNull();
  });

  it("the folded drops open again with their cards", async () => {
    a.getAnalysis.mockResolvedValue(checked());
    renderScreen();
    await loaded();
    fireEvent.click(btn("All drops"));
    expect(cards()).toHaveLength(3);
    expect(suggestions()).toBeNull(); // one row open at a time
    fireEvent.click(btn("All drops"));
    expect(within(panel()).queryByRole("list", { name: "Drops" })).toBeNull();
  });

  it("the ⋯ menu adds the likely ones in one step", async () => {
    a.getAnalysis.mockResolvedValue(checked((d) => d.drops.push(drop(1200, { visible: false, score: 0.7 }), drop(1300, { visible: false, score: 0.75 }))));
    a.patchOverrides.mockResolvedValue(ready());
    renderScreen();
    await loaded();
    await userEvent.click(within(await actions()).getByRole("menuitem", { name: "Add the 2 likely drops" }));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenCalledWith("p1", [
        { op: "promote_drop", t: 1300 }, { op: "confirm_drop", t: 1300 },
        { op: "promote_drop", t: 1200 }, { op: "confirm_drop", t: 1200 },
      ]),
    );
  });
});

describe("Drops panel: Play through and Mark drop", () => {
  it("plays each card from 2 bars before; Stop ends it and pauses", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(btn("Play through"));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(playheadAt()).toBe(406);
    expect(btn("Stop")).toBeInTheDocument();
    fireEvent.click(btn("Stop"));
    await waitFor(() => expect(btn("Play through")).toBeInTheDocument());
  });

  const without = (t: number) => answer((d) => {
    d.drops = d.drops.filter((x) => x.t !== t);
    d.overrides.drops_removed = [{ t, orphaned: false }];
  });

  it("No while it plays goes on to the next one, never back", async () => {
    a.patchOverrides.mockResolvedValue(without(810));
    renderScreen();
    await loaded();
    fireEvent.click(card("13:30"));
    fireEvent.click(btn("Play through"));
    fireEvent.click(noBtn());
    await waitFor(() => expect(within(list()).queryByRole("button", { name: /^Drop at 13:30/ })).toBeNull());
    expect(openAt()).toBe("Is the drop at 28:30 a drop?");
    expect(playheadAt()).toBe(1706);
    expect(btn("Stop")).toBeInTheDocument();
  });

  it("No to the last one ends it", async () => {
    a.getAnalysis.mockResolvedValue(answer(allConfirmed));
    a.patchOverrides.mockResolvedValue(answer((d) => {
      allConfirmed(d);
      d.drops = d.drops.filter((x) => x.t !== 1710);
      d.overrides.drops_removed = [{ t: 1710, orphaned: false }];
    }));
    renderScreen();
    await loaded();
    fireEvent.click(btn("All drops"));
    fireEvent.click(card("28:30"));
    fireEvent.click(btn("Play through"));
    fireEvent.click(noBtn());
    await waitFor(() => expect(btn("Play through")).toBeInTheDocument());
  });

  it("D adds a confirmed drop at the playhead", async () => {
    renderScreen();
    await loaded();
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("adding a drop once every drop is checked confirms it in the same PATCH: done stays done", async () => {
    a.getAnalysis.mockResolvedValue(answer(allConfirmed));
    a.patchOverrides.mockResolvedValue(answer((d) => (allConfirmed(d), d.drops.push(drop(1300, { source: "user", confirmed: true })))));
    renderScreen();
    await loaded();
    expect(next()).toHaveClass("primary");
    fireEvent.click(btn(/^Mark drop/));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "add_drop", t: 10 }, { op: "confirm_drop", t: 10 }]));
    await waitFor(() => expect(panel()).toHaveTextContent("All 4 checked"));
    expect(next()).toHaveClass("primary");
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
    key("n", { code: "KeyN" });
    await quiet();
    expect(a.patchOverrides).not.toHaveBeenCalled();
    input.remove();
  });

  it("⌥[ ⌥] step through the drops from the playhead; ⌥← ⌥→ move the open drop a bar", async () => {
    renderScreen();
    await loaded();
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(playheadAt()).toBe(410));
    key("]", { code: "BracketRight", altKey: true });
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    expect(playheadAt()).toBe(810);
    // the playhead moved on by hand: next is the one after it, not after the open card
    key("End", { code: "End", shiftKey: true });
    key("[", { code: "BracketLeft", altKey: true });
    await waitFor(() => expect(openAt()).toBe("Is the drop at 28:30 a drop?"));
    key("]", { code: "BracketRight", altKey: true }); // none after it: it stays, and says so
    await waitFor(() => expect(document.body).toHaveTextContent("No drop after the playhead."));
    expect(openAt()).toBe("Is the drop at 28:30 a drop?");
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 1710, to: 1712 }]));
  });

  it("playing up to a drop counts it down; while the music loads its own line has the spot", async () => {
    a.getProject.mockResolvedValue({ ...withMaster(), cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("ok", 0.91) } });
    const cut = { start: 0, end: 2000, camera_id: "c1", recording_id: "r1", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [] };
    const settings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
    a.getEdit.mockResolvedValue({ status: "ready", settings, effects: FX, footage: {}, blocked_reason: null, warning: null, edit: { shots: [cut], stats: { shots: 1, shares: [] }, notes: [], settings } } as never);
    renderScreen();
    await loaded();
    fireEvent.click(btn("Play through"));
    const audio = document.querySelector("audio")!;
    const down = () => document.querySelector(".drop-countdown");
    await waitFor(() => expect(down()).not.toBeNull());
    act(() => void audio.dispatchEvent(new Event("waiting")));
    expect(screen.getByText("Loading the music…")).toBeInTheDocument();
    expect(down()).toBeNull();
    act(() => void audio.dispatchEvent(new Event("playing")));
    expect(down()).not.toBeNull();
  });

  it("the countdown says a whole song name with a | in it", async () => {
    a.getAnalysis.mockResolvedValue(ready({ songs: analysisData().songs.map((s) => ({ ...s, name: "AC|DC" })) }));
    a.getProject.mockResolvedValue({ ...withMaster(), cameras: [cam("Cam 1", [rec("r1")], "c1")], sync: { r1: sync("ok", 0.91) } });
    const cut = { start: 0, end: 2000, camera_id: "c1", recording_id: "r1", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [] };
    const settings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
    a.getEdit.mockResolvedValue({ status: "ready", settings, effects: FX, footage: {}, blocked_reason: null, warning: null, edit: { shots: [cut], stats: { shots: 1, shares: [] }, notes: [], settings } } as never);
    renderScreen();
    await loaded();
    fireEvent.click(btn("Play through"));
    await waitFor(() => expect(document.querySelector(".drop-countdown")).toHaveTextContent(/· AC\|DC · hits in \d+ bars?$/));
  });

  it("selecting a song shows the song map tools, with Back to drops", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(screen.getByTestId("songs-row")).getByRole("button", { name: /^Song 1, / }));
    const side = await screen.findByRole("region", { name: "Song map details" });
    expect(within(side).getByRole("heading", { level: 2 })).toHaveTextContent("Song 1");
    expect(screen.queryByRole("region", { name: "Drops" })).toBeNull();
    fireEvent.click(within(side).getByRole("button", { name: "Back to Drops" }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });

  it("Song map summary (a plain button) shows today's summary in the panel's place, with Back to drops", async () => {
    renderScreen();
    await loaded();
    // the panel's one rare action is a plain button, not a ⋯ menu of one
    expect(within(panel()).queryByRole("button", { name: "Drops actions" })).toBeNull();
    await userEvent.click(within(panel()).getByRole("button", { name: "Song map summary" }));
    const side = await screen.findByRole("region", { name: "Song map details" });
    expect(within(side).getByRole("heading", { level: 2 })).toHaveTextContent("Song map");
    fireEvent.click(within(side).getByRole("button", { name: "Back to Drops" }));
    expect(await screen.findByRole("region", { name: "Drops" })).toBeInTheDocument();
  });

  it("no analysis yet: the panel says so plainly, nothing crashes", async () => {
    a.getAnalysis.mockReturnValue(new Promise(() => {}));
    renderScreen();
    expect(await screen.findByRole("region", { name: "Drops" })).toHaveTextContent("Loading the music analysis…");
    expect(within(panel()).queryByRole("list")).toBeNull();
    expect(next()).not.toHaveClass("primary");
  });

  it("analysis running shows its progress in place of the cards", async () => {
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.4 });
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("Analyzing the music… 40%"));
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
    await waitFor(() => expect(panel()).toHaveTextContent("Connect the music's drive to analyze it."));
    v2.unmount();
    a.getProject.mockResolvedValue(withMaster());
    a.getAnalysis.mockResolvedValue(ready({ grid: { beats: [], tempo: [], unsure: [], repaired: [], contested: [], shifted: [] } }));
    renderScreen();
    await waitFor(() => expect(panel()).toHaveTextContent("No steady beat found in this music."));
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
    await waitFor(() => expect(yesBtn()).toBeDisabled());
    for (const b of [noBtn(), within(answers()).getByRole("button", { name: "Earlier" }), within(answers()).getByRole("button", { name: "Later" })]) expect(b).toBeDisabled();
    expect(btn(/^Mark drop/)).toBeDisabled();
    expect(panel()).toHaveTextContent("Reconnecting…");
    expect(card("13:30")).toBeEnabled(); // hearing still works
    key("y", { code: "KeyY" });
    await waitFor(() => expect(screen.getByTestId("song-map-live")).toHaveTextContent("Reconnecting…"));
    key("ArrowRight", { altKey: true });
    key("d", { code: "KeyD" });
    await quiet();
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Drops: the count, the way forward and the tour", () => {
  it("the count is in two places and they agree: the step's badge and the panel's meter", async () => {
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("0 of 3 checked");
    expect(panel().querySelector(".panel-head")).not.toHaveTextContent(/\d/);
    expect(await screen.findByRole("link", { name: "Drops, 3 to check" })).toBeInTheDocument();
    expect(screen.getByTestId("song-map-head")).not.toHaveTextContent("to check");
    const go = next();
    expect(go).toBeEnabled();
    expect(go).not.toHaveClass("primary");
    fireEvent.click(go);
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/cuts"));
  });

  it("done with a single drop reads 1 drop checked, not All 1", async () => {
    a.getAnalysis.mockResolvedValue(answer((d) => (allConfirmed(d), (d.drops = d.drops.filter((x) => x.confirmed).slice(0, 1)))));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("1 drop checked");
  });

  it("done: every drop answered (the suggestions are optional); Next: Cuts is the one accent", async () => {
    a.getAnalysis.mockResolvedValue(answer(allConfirmed)); // the maybe at 10:00 is left as a suggestion
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("All 3 checked");
    const go = next();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
    expect(screen.queryByRole("link", { name: /^Drops, \d+ to check/ })).toBeNull();
    expect(suggestions()).not.toBeNull();
  });

  it("no drops: the panel says No drops yet and Next: Cuts is the accent", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [] }));
    renderScreen();
    await loaded();
    expect(panel()).toHaveTextContent("No drops yet. Press D on one.");
    const go = next();
    expect(primaries()).toHaveLength(1);
    expect(primaries()[0]).toBe(go);
  });

  it("the tour opens once on a first visit (the question, Play through, Missed one?, the strip) and is in Help", async () => {
    localStorage.removeItem("boothsync:tour:drops");
    renderScreen();
    const first = await screen.findByRole("dialog", { name: "Is it a drop?" });
    expect(first).toHaveTextContent("1 of 4");
    for (const name of ["Play through", "Missed one?", "When every drop is checked"]) {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Next" }));
      expect(await screen.findByRole("dialog", { name })).toBeInTheDocument();
    }
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }));
    expect(localStorage.getItem("boothsync:tour:drops")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Help" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Show the Drops tour" }));
    expect(await screen.findByRole("dialog", { name: "Is it a drop?" })).toBeInTheDocument();
  });
});

describe("Drops panel: how big, how it was found, and the place kept", () => {
  it("each card shows how big the drop lands and its shape in words, never a number", async () => {
    a.getAnalysis.mockResolvedValue(
      answer((d) => {
        setDrop(d, 410, { shape: "roll", intensity: 0.8 });
        setDrop(d, 810, { shape: "break", intensity: 0.2 });
      }),
    );
    renderScreen();
    await loaded();
    // nothing until the strength with the crowd in it answers: "Lands big" never turns into "Lands huge"
    expect(card("6:50")).not.toHaveTextContent("Lands");
    await waitFor(() => expect(card("6:50")).toHaveTextContent("Lands huge"));
    expect(card("6:50").getAttribute("aria-label")).toBe("Drop at 6:50, Song 1, Kick roll, lands huge, not checked yet");
    expect(card("13:30").getAttribute("aria-label")).toContain("Break");
    expect(card("13:30").textContent).not.toMatch(/0\.2|20%/);
    // no shape and no intensity (an older analysis): only its time
    expect(card("28:30").querySelector(".drop-card-meta")).toHaveTextContent(/^28:30$/);
  });

  it("keeps the open card across a step change and a reload; removing the project forgets it", async () => {
    const v = renderScreen();
    await loaded();
    fireEvent.click(card("13:30"));
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    expect(JSON.parse(localStorage.getItem("boothsync:drops-walk:p1")!)).toMatchObject({ at: 810 });
    v.unmount();
    // a reload (or coming back from Cuts): the panel opens where it was, not on the first unchecked drop
    renderScreen();
    await loaded();
    await waitFor(() => expect(openAt()).toBe("Is the drop at 13:30 a drop?"));
    const { forgetProject } = await import("../lib/storage");
    forgetProject("p1");
    expect(localStorage.getItem("boothsync:drops-walk:p1")).toBeNull();
  });
});

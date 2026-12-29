import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, AnalysisView, EngineEvent, Project } from "../api/types";
import { analysisData, drop, ready } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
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

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import { speech } from "../lib/announce";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
void emit;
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

/** The song map summary: on Drops, opened with Song map summary (Cuts shows the panel only while something is picked). */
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

/** The engine's answer: the fixture with `change` applied (ids renumbered like the engine's). */
function answer(change: (d: AnalysisData) => void): AnalysisView {
  const d = analysisData();
  change(d);
  d.drops.sort((x, y) => x.t - y.t).forEach((x, i) => (x.id = `d${i + 10}`));
  return { status: "ready", current: true, job_id: "a1", ...d };
}

/** A promise the test resolves by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  speech.gapMs = 20;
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
  a.patchOverrides.mockResolvedValue(ready());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
});
afterEach(() => {
  speech.gapMs = 1000;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const strip = () => screen.getByRole("group", { name: /^Song map/ });
const side = () => screen.getByRole("region", { name: "Song map details" });
const head = () => screen.getByTestId("song-map-head");
const parts = () => screen.getByTestId("parts-row");
const songsRow = () => screen.getByTestId("songs-row");
const live = () => screen.getByTestId("song-map-live");
const sideTitle = () => within(side()).getByRole("heading", { level: 2 });
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const loaded = async () => {
  await screen.findByRole("button", { name: /^Drop 1, Song 1/ });
};

/** View › Possible drops and Beat warnings are off by default (Phase 4a): turn both on. */
const showMarks = () => {
  toggleView(/^Possible drops/);
  toggleView("Beat warnings");
};
const dropAt = (t: number) => parts().querySelector(`.drop-flag:not(.possible)[data-t="${t}"]`);
const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });
const selectDrop = async (name: RegExp) => {
  fireEvent.click(within(parts()).getByRole("button", { name }));
  await waitFor(() => expect(sideTitle()).toHaveTextContent(/Drop/));
};

describe("Song map editing: dragging a drop", () => {
  it("snaps to bar lines, shows the readout and origin, then sends one move and draws it at once", async () => {
    const res = deferred<AnalysisView>();
    a.patchOverrides.mockReturnValue(res.promise);
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 }); // Drop 1, 410 s
    fireEvent.pointerMove(window, { clientX: 215.3, pointerId: 1 }); // 430.6 s -> bar line 430
    const readout = await within(strip()).findByRole("status");
    expect(readout).toHaveTextContent("Bar 211 · 7:10.0");
    expect(readout).toHaveTextContent("10 bars later");
    expect(readout).toHaveClass("popover", "drag-readout");
    expect(parts().querySelector(".drag-origin")).not.toBeNull();
    expect(dropAt(430)).not.toBeNull(); // the dragged line jumps to the bar line
    fireEvent.pointerUp(window, { clientX: 215.3, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410, to: 430 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
    expect(dropAt(430)).not.toBeNull(); // optimistic while saving
    expect(head()).toHaveTextContent("Saving…");
    expect(parts().querySelector(".drag-origin")).toBeNull();
    await act(async () =>
      res.resolve(answer((d) => {
        d.drops[0] = { ...d.drops[0], t: 430, bar: 211, moved: true };
        d.overrides.drops_moved = [{ from_t: 410, to_t: 430, orphaned: false }];
      })),
    );
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    await waitFor(() => expect(live()).toHaveTextContent("Drop 1 moved to bar 211, 7:10.0."));
    // the selection follows the drop by kind and time, though its id changed
    expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1");
    expect(side()).toHaveTextContent("7:10.0");
    expect(side()).toHaveTextContent("Moved by you.");
  });

  it("moving less than 4 px is a click; Esc cancels a drag and keeps the selection", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 207, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 207, pointerId: 1 });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    expect(await within(strip()).findByRole("status")).toBeInTheDocument();
    key("Escape");
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    expect(within(strip()).queryByRole("status")).toBeNull();
    expect(dropAt(410)).not.toBeNull();
    expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"); // Esc cancelled the drag, not the selection
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("a window that loses focus ends a drag without saving, and the playhead goes back", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    const was = playheadAt();
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    expect(playheadAt()).toBe(520);
    fireEvent.blur(window);
    expect(within(strip()).queryByRole("status")).toBeNull();
    expect(playheadAt()).toBe(was);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    // a press on a possible drop's head too
    showMarks();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 4, pointerId: 1, button: 0 });
    fireEvent.blur(window);
    fireEvent.pointerUp(window, { clientX: 300, clientY: 4, pointerId: 1 });
    await act(async () => {});
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("other keys and a right-click wait while a drop is dragged", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    key("Backspace", { code: "Backspace" }); // would remove Drop 1
    key("4", { code: "Digit4", altKey: true }); // would leave the step
    fireEvent.contextMenu(parts(), { clientX: 405, clientY: 10 });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(within(strip()).getByRole("status")).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410, to: 520 }]));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("skips bar lines within 2 beats of another drop", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 300.1, pointerId: 1 }); // 600.2 s: the possible drop sits at 600
    fireEvent.pointerUp(window, { clientX: 300.1, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410, to: 602 }]));
  });

  it("suspends auto-follow only while dragging", async () => {
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => ((frame = cb), 1));
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    renderScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "=" }); // 1000 s in view, from about the start
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    await screen.findByRole("button", { name: "Pause" });
    const inView = () => screen.getByTestId("ruler").textContent; // the times along the ruler
    const at = inView();
    const playTo = (t: number) => {
      const audio = document.querySelector("audio") as HTMLAudioElement;
      Object.defineProperty(audio, "paused", { configurable: true, value: false });
      audio.currentTime = t;
      act(() => frame(0));
    };
    fireEvent.pointerDown(parts(), { clientX: 405, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 450, pointerId: 1 });
    playTo(1500); // past the right edge, mid-drag: the view stays under the pointer
    expect(inView()).toBe(at);
    fireEvent.pointerUp(window, { clientX: 450, pointerId: 1 });
    playTo(1500);
    expect(inView()).not.toBe(at);
    await quiet();
  });

  it("a song start drags as one merge + split, one undo step", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(songsRow(), { clientX: 500, pointerId: 1, button: 0 }); // the boundary at 1000 s
    fireEvent.pointerMove(window, { clientX: 550, pointerId: 1 }); // 1100 s
    // the playhead follows the dragged start, and a guide line marks it through the timeline
    expect(playheadAt()).toBe(1100);
    expect(screen.getByTestId("drag-guide")).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 550, pointerId: 1 });
    expect(screen.queryByTestId("drag-guide")).toBeNull();
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "merge_songs", t: 1000 }, { op: "split_song", t: 1100 }]),
    );
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    expect(await screen.findByRole("menuitem", { name: "Undo Move song start" })).toBeEnabled();
  });
});

describe("Song map editing: drag at the edge, double-click, stale", () => {
  it("near the track's edge the view pans while dragging", async () => {
    renderScreen();
    await loaded();
    key("=", { code: "Equal" });
    key("=", { code: "Equal" }); // 4x around the playhead at 0: about 0..500 s in view
    await waitFor(() => expect(dropAt(410)).not.toBeNull());
    const before = parseFloat((dropAt(410) as HTMLElement).style.left);
    expect(before).toBeGreaterThan(700);
    fireEvent.pointerDown(parts(), { clientX: before, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 995, pointerId: 1 });
    // the origin line moves left with the view, and the target keeps going past what was in view
    await waitFor(() => expect(parseFloat((parts().querySelector(".drag-origin") as HTMLElement).style.left)).toBeLessThan(before));
    await waitFor(() => expect(Number(/Bar (\d+)/.exec(within(strip()).getByRole("status").textContent ?? "")?.[1])).toBeGreaterThan(250));
    fireEvent.pointerUp(window, { clientX: 995, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(1));
    const [[, [op]]] = a.patchOverrides.mock.calls as unknown as [[string, [{ op: string; to: number }]]];
    expect(op.op).toBe("move_drop");
    expect(op.to).toBeGreaterThan(500); // beyond what was in view when the drag started
  });

  it("double-click on a song selects it and focuses its Name field", async () => {
    renderScreen();
    await loaded();
    fireEvent.doubleClick(within(songsRow()).getByRole("button", { name: /^Song 2, / }));
    const name = await within(side()).findByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    fireEvent.change(name, { target: { value: "Closer" } });
    fireEvent.blur(name);
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "rename_song", t: 1495, name: "Closer" }]));
  });

  it("the undo stack is dropped when the analysis turns stale", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale", current: false, job_id: "a2", progress: 0.1 });
    act(() => emit({ type: "reconnected" }));
    await waitFor(() => expect(head()).toHaveTextContent("Out of date"));
    a.getAnalysis.mockResolvedValue(ready());
    act(() => emit({ type: "reconnected" }));
    await waitFor(() => expect(head()).not.toHaveTextContent("Out of date"));
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    expect(await screen.findByRole("menuitem", { name: "Undo" })).toBeDisabled();
  });
});

describe("Song map editing: possible drops", () => {
  it("one click on the head makes it a drop, drawn solid at once", async () => {
    const res = deferred<AnalysisView>();
    a.patchOverrides.mockReturnValue(res.promise);
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 4, pointerId: 1, button: 0 });
    fireEvent.pointerUp(window, { clientX: 300, clientY: 4, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 600 }]));
    expect(dropAt(600)).not.toBeNull();
    await act(async () => res.resolve(answer((d) => (d.drops[1] = { ...d.drops[1], visible: true, promoted: true }))));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2 · Song 1"));
    expect(side()).toHaveTextContent("Made a drop by you.");
  });

  it("keyboard activation selects a possible drop (never promotes); Make it a drop in the panel promotes", async () => {
    renderScreen();
    await loaded();
    showMarks();
    const btn = within(parts()).getByRole("button", { name: "Possible drop, bar 296, 10:00.0, only the kick comes back." });
    btn.focus();
    fireEvent.click(btn); // keyboard activation: detail 0
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop · Song 1"));
    expect(a.patchOverrides).not.toHaveBeenCalled();
    fireEvent.click(within(side()).getByRole("button", { name: "Make it a drop" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 600 }]));
  });

  it("a drop moved with the keys keeps the focus", async () => {
    a.patchOverrides.mockResolvedValue(ready({ drops: [drop(412, { id: "d1" })] }));
    renderScreen();
    await loaded();
    const flag = dropAt(410) as HTMLElement;
    flag.focus();
    fireEvent.click(flag); // keyboard activation: detail 0
    fireEvent.keyDown(flag, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalled());
    await waitFor(() => expect(dropAt(410)).toBeNull());
    await waitFor(() => expect(dropAt(412)).toHaveFocus());
  });

  it("a possible drop with another marker within --hit-min keeps its dashed line but no head; a press there selects", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ drops: [drop(410, { id: "d1" }), drop(600, { id: "d2", visible: false, kind: "bass_only" }), drop(630, { id: "d3", visible: false, kind: "bass_only" })] }),
    );
    renderScreen();
    await loaded();
    showMarks();
    const possibles = parts().querySelectorAll(".drop-flag.possible");
    expect(possibles).toHaveLength(2); // both lines drawn (15 px apart)
    expect(parts().querySelectorAll(".drop-flag.possible .drop-head")).toHaveLength(0);
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 4, pointerId: 1, button: 0 }); // at head height
    fireEvent.pointerUp(window, { clientX: 300, clientY: 4, pointerId: 1 });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop · Song 1"));
    await quiet();
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Song map editing: keys", () => {
  it("⌘Z and ⇧⌘Z are left alone while there is nothing to undo or redo", async () => {
    renderScreen();
    await loaded();
    expect(fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true })).toBe(true); // not prevented
    expect(fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true, shiftKey: true })).toBe(true);
    expect(a.patchOverrides).not.toHaveBeenCalled();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    expect(fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true, shiftKey: true })).toBe(true); // nothing to redo yet
    expect(fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true })).toBe(false); // now it undoes
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
  });

  it("D adds a drop at the playhead's nearest bar line; with a possible drop selected it promotes", async () => {
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 2, / })); // playhead to 1000 s
    await waitFor(() => expect(playheadAt()).toBe(1000));
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "add_drop", t: 1000 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Drop added at bar 496."));
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 28, pointerId: 1, button: 0 }); // select the possible drop
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Possible drop"));
    key("d", { code: "KeyD" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "promote_drop", t: 600 }]));
  });

  it("⌫ removes the selected drop; ⌥→ moves it a bar, ⌥⇧← a phrase", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 2, Song 1/);
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 810, to: 812 }]));
    expect(playheadAt()).toBe(810); // the plain-arrow seek did not happen
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    // the engine answered with the old map: the selection fell back to the summary; select again
    await selectDrop(/^Drop 2, Song 1/);
    key("ArrowLeft", { altKey: true, shiftKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 810, to: 794 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    await selectDrop(/^Drop 2, Song 1/);
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
  });

  it("S splits the song at the playhead; ⌫ on a boundary merges", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Drop 2, Song 1/ })); // playhead 810
    await waitFor(() => expect(playheadAt()).toBe(810));
    key("s", { code: "KeyS" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "split_song", t: 810 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Song split at bar 401."));
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song boundary between Song 1 and Song 2/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song boundary"));
    key("Delete", { code: "Delete" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "merge_songs", t: 1000 }]));
  });

  it("B / ⇧B move beat 1 in the selected part; plain arrows still seek", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 175, pointerId: 1, button: 0 }); // the build, 300..410
    fireEvent.pointerCancel(window, { pointerId: 1 }); // let go: the keys wait while a press is down
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Build · Song 1"));
    key("b", { code: "KeyB" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "shift_bars", start: 300, end: 410, shift: 1 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    key("B", { code: "KeyB", shiftKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "shift_bars", start: 300, end: 410, shift: -1 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Beat 1 moved one beat earlier."));
  });

  it("⌘Z restores the overrides from before the edit; ⇧⌘Z restores them again", async () => {
    const moved = answer((d) => {
      d.drops[0] = { ...d.drops[0], t: 412, bar: 202, moved: true };
      d.overrides.drops_moved = [{ from_t: 410, to_t: 412, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(moved).mockResolvedValueOnce(ready()).mockResolvedValueOnce(moved);
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_moved: [], drops_added: [] }) }]);
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Move Drop 1."));
    key("z", { code: "KeyZ", metaKey: true, shiftKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(3));
    expect(a.patchOverrides.mock.calls[2][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_moved: [{ from_t: 410, to_t: 412 }] }) }]);
    await waitFor(() => expect(live()).toHaveTextContent("Redid: Move Drop 1."));
  });

  it("R moves focus to the Name field; ↵ saves, an empty name restores the default", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 2, / }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 2"));
    key("r", { code: "KeyR" });
    const name = within(side()).getByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveAttribute("placeholder", "Song 2");
    expect(name).toHaveAttribute("maxLength", "80");
    fireEvent.change(name, { target: { value: "Closer" } });
    fireEvent.keyDown(name, { key: "Enter" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "rename_song", t: 1495, name: "Closer" }]));
    fireEvent.change(name, { target: { value: "Oops" } });
    fireEvent.keyDown(name, { key: "Escape" });
    expect(name).toHaveValue("");
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("edit keys are ignored while typing", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 2, / }));
    const name = await within(side()).findByRole("textbox", { name: "Name" });
    fireEvent.keyDown(name, { key: "d", code: "KeyD" });
    fireEvent.keyDown(name, { key: "z", code: "KeyZ", metaKey: true });
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });
});

describe("Song map editing: side panel and menus", () => {
  it("drop: nudges, Drop time is right, Remove drop", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 2, Song 1/);
    fireEvent.click(within(side()).getByRole("button", { name: "Move one bar later" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "move_drop", t: 810, to: 812 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    await selectDrop(/^Drop 2, Song 1/);
    fireEvent.click(within(side()).getByRole("button", { name: "Drop time is right" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "confirm_drop", t: 810 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    fireEvent.click(within(side()).getByRole("button", { name: "Remove drop" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
  });

  it("a drop that needs no check has no Drop time is right", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    expect(within(side()).queryByRole("button", { name: "Drop time is right" })).toBeNull();
  });

  it("song: Split here says why it is disabled; Merge with next / previous", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / })); // playhead 10: inside Song 1
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 1"));
    expect(within(side()).getByRole("button", { name: "Split here" })).toBeEnabled();
    expect(within(side()).queryByRole("button", { name: "Merge with previous" })).toBeNull();
    fireEvent.click(within(side()).getByRole("button", { name: "Merge with next" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "merge_songs", t: 1000 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    // Song 2 selected by keyboard (its start), then the playhead is moved out of it
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 2, / }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 2"));
    key("Home"); // playhead to the start: outside Song 2
    await waitFor(() => expect(within(side()).getByRole("button", { name: "Split here" })).toBeDisabled());
    expect(side()).toHaveTextContent("Move the playhead into this song to split it.");
    expect(within(side()).getByRole("button", { name: "Merge with previous" })).toBeInTheDocument();
  });

  it("bar start unsure stretch: Move beat 1 and Bar lines are right", async () => {
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.click(within(parts()).getByRole("button", { name: /^Bar start unsure,/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Bar start unsure"));
    expect(within(side()).getByRole("group", { name: "Move beat 1 in this stretch" })).toBeInTheDocument();
    fireEvent.click(within(side()).getByRole("button", { name: "Bar lines are right" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "confirm_bars", start: 1700, end: 1736 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    fireEvent.click(within(parts()).getByRole("button", { name: /^Bar start unsure,/ }));
    fireEvent.click(await within(side()).findByRole("button", { name: "One beat later" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "shift_bars", start: 1700, end: 1736, shift: 1 }]));
  });

  it("a range over a bar start unsure stretch offers Bar lines are right for the range", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 600, pointerId: 1, button: 0 }); // 1200 s, the last groove (1100..1990)
    await waitFor(() => expect(sideTitle()).toHaveTextContent(/^Groove/));
    expect(within(side()).queryByRole("button", { name: "Bar lines are right" })).toBeNull();
    fireEvent.pointerDown(parts(), { clientX: 520, pointerId: 1, button: 0, shiftKey: true }); // back to the mix: a range
    await waitFor(() => expect(sideTitle()).toHaveTextContent("2 sections selected"));
    fireEvent.click(within(side()).getByRole("button", { name: "Bar lines are right" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "confirm_bars", start: 900, end: 1990 }]));
  });

  it("a mix part offers Split song at the end of this mix", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 520, pointerId: 1, button: 0 }); // 1040 s, the mix
    await waitFor(() => expect(sideTitle()).toHaveTextContent(/^Mix/));
    fireEvent.click(within(side()).getByRole("button", { name: "Split song at the end of this mix" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "split_song", t: 1100 }]));
  });

  it("a section's type is tiles in its panel, always in view: one click sets it; the ⋯ has no Type item", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 520, pointerId: 1, button: 0 }); // 1040 s, the mix
    await waitFor(() => expect(sideTitle()).toHaveTextContent(/^Mix/));
    const tiles = within(side()).getByRole("radiogroup", { name: "Section type" });
    // the kinds in the order they come in a song, the current one lit
    const kinds = within(tiles).getAllByRole("radio").map((r) => r.textContent ?? "");
    expect(kinds).toHaveLength(9);
    expect(kinds.map((k) => k.split(" ")[0])).toEqual(["Intro", "Verse", "Hook", "Groove", "Build", "Drop", "Breakdown", "Outro", "Mix"]);
    expect(within(tiles).getByRole("radio", { checked: true })).toHaveTextContent(/^Mix/);
    fireEvent.click(within(side()).getByRole("button", { name: "Item actions" }));
    expect(within(side()).queryByRole("menuitem", { name: "Type…" })).toBeNull();
    key("Escape");
    fireEvent.click(within(tiles).getByRole("radio", { name: "Groove" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [expect.objectContaining({ op: "set_part_kind", kind: "groove" })]));
  });

  it("right-click on a drop opens its menu; Remove drop sends", async () => {
    renderScreen();
    await loaded();
    fireEvent.contextMenu(parts(), { clientX: 405, clientY: 10 });
    const menu = await screen.findByRole("menu", { name: "Song map item" });
    expect(within(menu).getByRole("menuitem", { name: "Play from 2 bars before" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove drop" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
    expect(screen.queryByRole("menu", { name: "Song map item" })).toBeNull();
  });

  it("right-click on the songs row splits there; Esc closes the menu", async () => {
    renderScreen();
    await loaded();
    fireEvent.contextMenu(songsRow(), { clientX: 700.3, clientY: 10 }); // 1400.6 s
    const menu = await screen.findByRole("menu", { name: "Song map item" });
    key("Escape");
    expect(screen.queryByRole("menu", { name: "Song map item" })).toBeNull();
    fireEvent.contextMenu(songsRow(), { clientX: 700.3, clientY: 10 });
    void menu;
    fireEvent.click(await screen.findByRole("menuitem", { name: "Split here" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "split_song", t: 1400 }]));
  });

  it("Reset edits… confirms (focus on Cancel), then restores no overrides; undo names it", async () => {
    a.getAnalysis.mockResolvedValue(ready({ overrides: { drops_added: [{ t: 1300, orphaned: false }] } }));
    await renderSummary();
    await loaded();
    fireEvent.click(await within(side()).findByRole("button", { name: "Reset edits…" }));
    const dlg = screen.getByRole("dialog", { name: "Reset song map edits?" });
    expect(dlg).toHaveTextContent("Your 1 edit (drops, songs, names and bar shifts) is removed and the map goes back to the analysis. This also clears the drops you confirmed. You can undo this.");
    expect(within(dlg).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dlg).getByRole("button", { name: "Reset edits" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "restore", overrides: {} }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Undo Reset edits" }));
    await waitFor(() =>
      expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "restore", overrides: expect.objectContaining({ drops_added: [{ t: 1300 }] }) }]),
    );
  });

  it("Free up disk space deletes the stems and says how much was freed", async () => {
    a.deleteStems.mockResolvedValue({ deleted: true, freed_bytes: 334 * 1024 * 1024 });
    renderScreen();
    await loaded();
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Free up disk space" }));
    await waitFor(() => expect(a.deleteStems).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.getByRole("menu")).toHaveTextContent("Freed 334 MB. BoothSync makes those files again on the next analysis."));
  });
});

describe("Song map editing: failures and paused edits", () => {
  it("a rejected edit is reverted with the reason, in the head and the live region", async () => {
    a.patchOverrides.mockRejectedValue(new ApiError(400, "invalid_op", "there is already a drop at 13:30.0"));
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 300.1, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 300.1, pointerId: 1 });
    await waitFor(() => expect(head()).toHaveTextContent("Not saved: there's already a drop at bar 297."));
    await waitFor(() => expect(live()).toHaveTextContent("Not saved: there's already a drop at bar 297."));
    expect(dropAt(410)).not.toBeNull();
    expect(dropAt(602)).toBeNull();
    expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"); // the selection went back with it
  });

  it("a network failure reverts and holds the queue; Retry re-sends the same ops", async () => {
    a.patchOverrides.mockRejectedValueOnce(new ApiError(0, "network", "offline"));
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    const retry = await within(head()).findByRole("button", { name: "Try again" });
    expect(head()).toHaveTextContent("Not saved. Try again");
    expect(retry.closest(".save-state")).toHaveClass("danger-text");
    expect(dropAt(410)).not.toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1]).toEqual(a.patchOverrides.mock.calls[0]);
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
  });

  it("a 409 stale drops the queue and refetches", async () => {
    a.patchOverrides.mockRejectedValue(new ApiError(409, "stale", ""));
    renderScreen();
    await loaded();
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale", current: false, job_id: "a2", progress: 0.1 });
    await selectDrop(/^Drop 1, Song 1/);
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(head()).toHaveTextContent("Out of date"));
    expect(live()).toHaveTextContent("Not saved. Edits are paused until the song map is up to date.");
  });

  it("an out-of-date map takes no edits: keys say why, no drag, no panel buttons", async () => {
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "stale", current: false, job_id: "a2", progress: 0.4 });
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    expect(within(strip()).queryByRole("status")).toBeNull();
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1"));
    expect(side()).toHaveTextContent("Edits are paused until the song map is up to date.");
    expect(within(side()).queryByRole("button", { name: "Remove drop" })).toBeNull();
    key("d", { code: "KeyD" });
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(live()).toHaveTextContent("Edits are paused until the song map is up to date."));
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("a failed re-run of the current master keeps the map editable under the failure notice", async () => {
    a.getAnalysis.mockResolvedValue({ ...ready(), status: "failed", current: true, job_id: "a2", detail: "RuntimeError: boom" });
    renderScreen();
    await loaded();
    expect(strip()).not.toHaveClass("dim");
    expect(strip()).toHaveAccessibleName("Song map");
    expect(head()).toHaveTextContent("Analysis failed");
    expect(within(head()).queryByText("Out of date")).toBeNull();
    expect(side().querySelector(".notice.error")).toHaveTextContent("Music analysis failed.");
    expect(within(side()).getByRole("button", { name: "Check next" })).toBeInTheDocument();
    await selectDrop(/^Drop 2, Song 1/);
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
  });

  it("selection lost after an edit (a merge): the song map's panel goes on Cuts", async () => {
    a.patchOverrides.mockResolvedValue(answer((d) => (d.songs = [{ ...d.songs[0], end: 1990 }])));
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song boundary/ }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song boundary"));
    fireEvent.click(within(side()).getByRole("button", { name: "Merge songs" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Song map details" })).toBeNull());
    await waitFor(() => expect(live()).toHaveTextContent("Songs merged."));
  });
});

describe("Song map editing: shortcut sheet", () => {
  it("lists the edit keys", async () => {
    renderScreen();
    await loaded();
    fireEvent.keyDown(window, { key: "?" });
    const dlg = await screen.findByRole("dialog");
    // the grouped sheet's Drops line (Phase 4a final review)
    for (const text of ["Add a drop at the playhead", "Remove a drop", "a bar", "Split the song at the playhead", "Rename", "Move beat 1", "Undo"])
      expect(dlg).toHaveTextContent(text);
  });
});

void drop;

describe("Song map editing: fix round 1", () => {
  const withDrop = (t: number) =>
    answer((d) => {
      d.drops.push(drop(t, { source: "user", bar: (t - 10) / 2 + 1 }));
      d.overrides.drops_added = [{ t, orphaned: false }];
    });

  it("D selects the new drop once the engine has it (and keeps it selected)", async () => {
    a.patchOverrides.mockResolvedValue(withDrop(1300));
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 650, pointerId: 1, button: 0 }); // 1300 s, in the groove
    fireEvent.pointerUp(window, { clientX: 650, pointerId: 1 });
    await waitFor(() => expect(playheadAt()).toBe(1300));
    key("d", { code: "KeyD" });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    expect(sideTitle()).toHaveTextContent("Drop 1 · Song 2");
    expect(dropAt(1300)).toHaveAttribute("aria-current", "true");
  });

  it("S and the split verbs select the new song boundary", async () => {
    const split = answer((d) => {
      d.songs = [d.songs[0], { ...d.songs[1], end: 1400 }, { id: "s3", start: 1400, end: 1990, bpm: 122, name: null }];
      d.overrides.song_splits = [{ t: 1400, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValue(split);
    renderScreen();
    await loaded();
    fireEvent.contextMenu(songsRow(), { clientX: 700, clientY: 10 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Split here" }));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    expect(sideTitle()).toHaveTextContent("Song boundary");
    expect(side()).toHaveTextContent("Song 2 and Song 3");
  });

  it("text typed in one song's Name is saved to that song when another song is selected", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    const name = await within(side()).findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Opener" } });
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 2, / }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 2"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(1));
    expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "rename_song", t: 505, name: "Opener" }]);
    expect(within(side()).getByRole("textbox", { name: "Name" })).toHaveValue(""); // Song 2's own field, empty
  });

  it("text typed in a part's Name is not lost when a drop is clicked", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 175, pointerId: 1, button: 0 }); // the build
    const name = await within(side()).findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Riser" } });
    fireEvent.pointerDown(parts(), { clientX: 405, pointerId: 1, button: 0 }); // Drop 2 (no blur: pointerdown is prevented)
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2"));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "rename_part", t: 355, name: "Riser" }]));
  });

  it("the selection stays on the dragged drop during the drag", async () => {
    renderScreen();
    await loaded();
    fireEvent.pointerDown(parts(), { clientX: 205, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 260, pointerId: 1 });
    await within(strip()).findByRole("status");
    expect(sideTitle()).toHaveTextContent("Drop 1 · Song 1");
    expect(dropAt(520)).toHaveAttribute("aria-current", "true");
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    await quiet();
  });

  it("no beat grid: D and S say why, menus offer no edits", async () => {
    a.getAnalysis.mockResolvedValue(ready({ grid: { ...analysisData().grid, beats: [], tempo: [] } }));
    renderScreen();
    await loaded();
    key("d", { code: "KeyD" });
    key("s", { code: "KeyS" });
    await waitFor(() => expect(live()).toHaveTextContent("No steady beat found in this music."));
    fireEvent.contextMenu(parts(), { clientX: 405, clientY: 10 });
    expect(await screen.findByRole("menuitem", { name: "Remove drop" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: "Play from 2 bars before" })).toBeEnabled();
    expect(a.patchOverrides).not.toHaveBeenCalled();
  });

  it("while a failed save is held, new edits are refused with Not saved. Try again", async () => {
    a.patchOverrides.mockRejectedValueOnce(new ApiError(0, "network", "offline"));
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    await within(head()).findByRole("button", { name: "Try again" });
    key("Backspace", { code: "Backspace" });
    // queued behind "Not saved." by the announcer's 1 s gap
    await waitFor(() => expect(live()).toHaveTextContent("Not saved. Try again"), { timeout: 3000 });
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
  });

  it("a drop picked the moment a save lands stays picked, though the one picked before it is gone from the answer", async () => {
    a.patchOverrides.mockResolvedValueOnce(ready()); // Drop 1 is back where it was: the moved one it was selected as is gone
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    // the click comes after the answer is drawn and before React runs that drawing's effects: React goes at its own pace,
    // as in the app, not a test's
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    await new Promise<void>((clicked) => {
      const seen = new MutationObserver(() => {
        if (!head().textContent?.includes("Saved")) return;
        seen.disconnect();
        within(parts()).getByRole("button", { name: /^Drop 2, Song 1/ }).click();
        clicked();
      });
      seen.observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Drop 2"));
  });

  it("while an edit saves, Undo names that edit", async () => {
    const res = deferred<AnalysisView>();
    a.patchOverrides.mockResolvedValueOnce(ready()).mockReturnValueOnce(res.promise);
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 1, Song 1/);
    key("ArrowRight", { altKey: true });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    await selectDrop(/^Drop 2, Song 1/);
    fireEvent.click(within(side()).getByRole("button", { name: "Remove drop" }));
    await waitFor(() => expect(head()).toHaveTextContent("Saving…"));
    fireEvent.click(within(head()).getByRole("button", { name: "Song map actions" }));
    expect(await screen.findByRole("menuitem", { name: "Undo Remove Drop 2" })).toBeEnabled();
    await act(async () => res.resolve(ready()));
  });

  it("a confirm refused because the drop is off the bar line reads plainly", async () => {
    a.patchOverrides.mockRejectedValue(new ApiError(400, "invalid_op", "the drop at 13:30.0 is off the bar line; move it onto a bar line first"));
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 2, Song 1/);
    fireEvent.click(within(side()).getByRole("button", { name: "Drop time is right" }));
    await waitFor(() => expect(head()).toHaveTextContent("Not saved: move the drop onto a bar line first."));
  });

  it("a press on the possible-drop head promotes on release inside it; dragging off cancels", async () => {
    renderScreen();
    await loaded();
    showMarks();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 4, pointerId: 1, button: 0 });
    fireEvent.pointerUp(window, { clientX: 340, clientY: 4, pointerId: 1 });
    await quiet();
    expect(a.patchOverrides).not.toHaveBeenCalled();
    fireEvent.pointerDown(parts(), { clientX: 300, clientY: 4, pointerId: 1, button: 0 });
    expect(a.patchOverrides).not.toHaveBeenCalled(); // not on press
    fireEvent.pointerUp(window, { clientX: 301, clientY: 5, pointerId: 1 });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "promote_drop", t: 600 }]));
  });

  it("the context menu stays inside the viewport and arrow keys move through it", async () => {
    renderScreen();
    await loaded();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("context-menu")
        ? ({ left: 990, top: 700, right: 1190, bottom: 780, width: 200, height: 80, x: 990, y: 700, toJSON: () => ({}) } as DOMRect)
        : ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
    fireEvent.contextMenu(parts(), { clientX: 405, clientY: 700 });
    const menu = await screen.findByRole("menu", { name: "Song map item" });
    expect(parseFloat(menu.style.left)).toBeLessThanOrEqual(1024 - 200);
    expect(parseFloat(menu.style.top)).toBeLessThanOrEqual(768 - 80);
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    key("ArrowDown");
    expect(items[1]).toHaveFocus();
    key("ArrowDown");
    expect(items[2]).toHaveFocus(); // Remove drop, Play from 2 bars before, Add as clip
    key("ArrowDown");
    expect(items[0]).toHaveFocus(); // wraps
    key("ArrowUp");
    expect(items[2]).toHaveFocus();
    expect(playheadAt()).toBe(10); // the arrows did not reach the timeline (it opened at the music's start)
  });

  it("⌘Z does not undo while the jobs popover is open", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 2, Song 1/);
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: /No jobs/ }));
    expect(screen.getByRole("dialog", { name: /Jobs/ })).toBeInTheDocument();
    key("z", { code: "KeyZ", metaKey: true });
    await act(async () => {});
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
    key("Escape");
    expect(screen.queryByRole("dialog", { name: /Jobs/ })).toBeNull();
    key("z", { code: "KeyZ", metaKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
  });

  it("keys that get past an open menu (⌫, ⌥ arrows) do not edit behind it", async () => {
    renderScreen();
    await loaded();
    await selectDrop(/^Drop 2, Song 1/);
    fireEvent.click(within(side()).getByRole("button", { name: "Item actions" }));
    expect(within(side()).getByRole("menu")).toBeInTheDocument();
    key("Backspace", { code: "Backspace" });
    key("ArrowRight", { altKey: true });
    await act(async () => {}); // flush anything the keys might have started
    expect(a.patchOverrides).not.toHaveBeenCalled();
    key("Escape");
    expect(within(side()).queryByRole("menu")).toBeNull();
    key("Backspace", { code: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenLastCalledWith("p1", [{ op: "remove_drop", t: 810 }]));
  });

  it("a song's panel ⋯ has Rename, Split here and the merge verbs", async () => {
    renderScreen();
    await loaded();
    fireEvent.click(within(songsRow()).getByRole("button", { name: /^Song 1, / }));
    await waitFor(() => expect(sideTitle()).toHaveTextContent("Song 1"));
    fireEvent.click(within(side()).getByRole("button", { name: "Item actions" }));
    const menu = within(side()).getByRole("menu");
    for (const n of ["Rename", "Split here", "Merge with next"]) expect(within(menu).getByRole("menuitem", { name: n })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Split here" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "split_song", t: 10 }]));
  });
});

describe("Song map editing: No on the Drops step", () => {
  it("removes the drop as one undoable edit; the toast's Undo restores the overrides from before", async () => {
    localStorage.setItem("boothsync:tour:drops", "1");
    const removed = answer((d) => {
      d.drops.splice(0, 1);
      d.overrides.drops_removed = [{ t: 410, orphaned: false }];
    });
    a.patchOverrides.mockResolvedValueOnce(removed).mockResolvedValueOnce(ready());
    render(
      <MemoryRouter initialEntries={["/p/p1/drops"]}>
        <App />
      </MemoryRouter>,
    );
    const drops = await screen.findByRole("region", { name: "Drops" });
    fireEvent.click(await within(drops).findByRole("button", { name: /^No\b/ }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "remove_drop", t: 410 }]));
    await waitFor(() => expect(head()).toHaveTextContent("Saved"));
    const toast = (await screen.findByText("Drop at 6:50 removed")).closest(".toast") as HTMLElement;
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1]).toEqual([{ op: "restore", overrides: expect.objectContaining({ drops_removed: [] }) }]);
  });
});


import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, EventSetIn, EventSetView, Project } from "../api/types";
import { cam, project, rec, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getSteps: vi.fn(),
      getEvent: vi.fn(), putEventSets: vi.fn(), makeSets: vi.fn(), putBackSet: vi.fn(), makeSetAgain: vi.fn(), undoEvent: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});
import { api, subscribe } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
const TRACK_W = 1000;
const LONG = 10_000; // 10 s a pixel

const set = (id: string, name: string, start: number, end: number, over: Partial<EventSetView> = {}): EventSetView => ({
  id, name, start, end, cameras: {}, project_id: null, folder: null, state: "none", on: [], not_ready: null, filmed_s: {}, progress: null, error: null, error_code: null, ...over,
});
const TWO = [set("s1", "Opener", 0, 4000), set("s2", "Marisol", 3800, 8000)];
let p: Project;
let sets: EventSetView[];
const Where = () => <output data-testid="where">{useLocation().pathname}</output>;

async function open(path = "/p/p1/sets") {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  );
  await screen.findByRole("region", { name: "Sets" });
  await waitFor(() => expect(a.getEvent).toHaveBeenCalled());
  await act(async () => {});
}
const panel = () => screen.getByRole("region", { name: "Sets" });
const sent = (): EventSetIn[] => a.putEventSets.mock.lastCall![1];
const seek = (t: number) => {
  const tracks = screen.getByTestId("tracks");
  fireEvent.pointerDown(tracks, { button: 0, pointerId: 1, clientX: t / 10 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: t / 10 });
};

beforeEach(() => {
  localStorage.clear();
  p = project({
    master_audio: { ...project().master_audio!, duration_s: LONG },
    event: { sets: [] },
    cameras: [cam("Booth", [rec("b", { duration_s: LONG })]), cam("Late", [rec("l", { duration_s: 5000 })])],
    sync: { b: sync("ok"), l: { ...sync("ok"), offset_s: 5000 } },
  });
  sets = TWO;
  a.getProject.mockImplementation(async () => p);
  a.projectJobs.mockResolvedValue([]);
  a.health.mockResolvedValue({ ok: true } as never);
  a.getSteps.mockResolvedValue({ done: [], drops_todo: null } as never);
  a.waveform.mockRejectedValue(new ApiError(404, "none"));
  a.getEvent.mockImplementation(async () => ({ sets }));
  a.putEventSets.mockImplementation(async (_, list) => ({ sets: (sets = list.map((s) => ({ ...(sets.find((x) => x.id === s.id) ?? set(s.id, "", 0, 0)), ...s }))) }));
  vi.mocked(subscribe).mockImplementation((fn) => ((emit = fn), () => {}));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("Sets", () => {
  it("has three steps, and another step's address comes here", async () => {
    await open("/p/p1/cuts");
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sets");
    const nav = screen.getByRole("navigation", { name: "Project steps" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent)).toEqual([expect.stringContaining("Import"), expect.stringContaining("Sync"), expect.stringContaining("Sets")]);
    fireEvent.keyDown(window, { code: "Digit4", altKey: true });
    expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/sets");
  });

  it("S adds a set at the playhead that ends where the next one starts, and ⌘Z takes it back", async () => {
    sets = [TWO[1]];
    await open();
    seek(1000);
    fireEvent.keyDown(window, { key: "s", code: "KeyS" });
    await waitFor(() => expect(a.putEventSets).toHaveBeenCalled());
    expect(sent()).toEqual([expect.objectContaining({ name: "Set 1", start: 1000, end: 3800 }), expect.objectContaining({ id: "s2", start: 3800 })]);
    expect(within(panel()).getByRole("button", { name: "Make 2 projects" })).toBeEnabled();
    fireEvent.keyDown(window, { key: "z", code: "KeyZ", metaKey: true });
    await waitFor(() => expect(sent().map((s) => s.id)).toEqual(["s2"]));
  });

  it("dragging an edge moves only that one, and a press of an arrow moves it a tenth", async () => {
    await open();
    const grip = screen.getByRole("slider", { name: "Opener, end" });
    fireEvent.pointerDown(grip, { button: 0, pointerId: 1, clientX: 400 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 450 });
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 450 });
    await waitFor(() => expect(a.putEventSets).toHaveBeenCalledTimes(1));
    expect(sent().map((s) => [s.start, s.end])).toEqual([[0, 4500], [3800, 8000]]);
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    await waitFor(() => expect(sent()[0].end).toBe(4499.9));
  });

  it("a camera that wasn't recording has no working switch; turning off the last one says what is missing", async () => {
    await open();
    expect(screen.getByRole("switch", { name: /Late/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("switch", { name: /Booth/ }));
    expect(within(panel()).getByRole("button", { name: "Make 2 projects. Opener: turn on a camera" })).toBeDisabled();
    await waitFor(() => expect(sent()[0].cameras).toEqual({ booth: false }));
  });

  it("a name that was emptied goes back to the set's number", async () => {
    await open();
    const field = screen.getByRole("textbox", { name: "Set name" });
    await userEvent.clear(field);
    fireEvent.blur(field);
    await waitFor(() => expect(sent()[0].name).toBe("Set 1"));
  });

  it("a save that is refused puts the sets back and says so", async () => {
    a.putEventSets.mockRejectedValue(new ApiError(500, "boom"));
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Delete set" }));
    expect(await screen.findByText("Couldn't save that. Try again.")).toBeVisible();
    expect(within(panel()).getByText(/Opener/)).toBeVisible();
  });

  it("asks before it makes sets from cameras that need a look, and before it copies", async () => {
    a.makeSets
      .mockRejectedValueOnce(new ApiError(409, "needs_look", "", undefined, { count: 2, left_out: 1 }))
      .mockRejectedValueOnce(new ApiError(409, "needs_space", "", undefined, { bytes: 5e9 }))
      .mockImplementation(async () => ({ sets: (sets = sets.map((s) => ({ ...s, state: "making" as const }))) }));
    await open();
    await userEvent.click(within(panel()).getByRole("button", { name: "Make 2 projects" }));
    const look = await screen.findByRole("dialog", { name: "2 recordings still need a look" });
    expect(within(look).getByText("1 has no place in the music yet, and won't be in any set.")).toBeVisible();
    expect(within(look).getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
    await userEvent.click(within(look).getByRole("button", { name: "Make them anyway" }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Use 5.0 GB more on this drive?" })).getByRole("button", { name: "Use 5.0 GB" }));
    await waitFor(() => expect(a.makeSets).toHaveBeenLastCalledWith("p1", { sure: true, copy_ok: true }));
    expect(await within(panel()).findByRole("button", { name: "Making 2 projects…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "This is one set" })).toBeNull();
  });

  it("the safe answer has the keyboard when cameras need a look", async () => {
    a.makeSets.mockRejectedValue(new ApiError(409, "needs_look", "", undefined, { count: 2 }));
    await open();
    await userEvent.click(within(panel()).getByRole("button", { name: "Make 2 projects" }));
    expect(within(await screen.findByRole("dialog")).getByRole("link", { name: "Go to Sync" })).toHaveFocus();
  });

  it("the message's Undo goes as soon as it would take back something else", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Delete set" }));
    expect(await screen.findByText("Deleted Opener")).toBeVisible();
    await act(async () => {});
    expect(screen.getByText("Deleted Opener")).toBeVisible(); // saved meanwhile
    await userEvent.click(screen.getByRole("switch", { name: /^Late/ }));
    await waitFor(() => expect(screen.queryByText("Deleted Opener")).toBeNull());
  });

  it("the keyboard goes on from the card that opened, also after a delete", async () => {
    await open();
    within(panel()).getByRole("button", { name: /Marisol/ }).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("listitem", { name: "Marisol" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Delete set" }));
    await waitFor(() => expect(screen.getByRole("listitem", { name: "Opener" })).toHaveFocus());
  });

  it("cameras with no place in the music yet are said as that, with the way to Sync", async () => {
    p = { ...p, sync: { b: sync("manual_required"), l: sync("pending") } };
    await open();
    expect(within(panel()).getAllByText("Not synced yet")).toHaveLength(2);
    expect(within(panel()).queryByText("Wasn't recording")).toBeNull();
    expect(within(panel()).getByRole("button", { name: /no camera is synced yet/ })).toBeDisabled();
    expect(within(panel()).getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("a set that runs far into the next one can end where that starts", async () => {
    sets = [set("s1", "Opener", 0, LONG), set("s2", "Marisol", 3800, LONG)];
    await open();
    expect(within(panel()).getByText("Shares 1 h 43 min with the next set")).toBeVisible();
    await userEvent.click(within(panel()).getByRole("button", { name: "End it where the next starts" }));
    await waitFor(() => expect(sent().map((s) => s.end)).toEqual([3800, LONG]));
    expect(within(panel()).queryByText(/^Shares/)).toBeNull();
  });

  it("says it is loading before the sets are there", async () => {
    a.getEvent.mockReturnValue(new Promise(() => {}));
    await open();
    expect(within(panel()).getByText("Loading the sets")).toBeInTheDocument();
  });

  it("a made set opens and can't be changed, a failed one says why, and a removed one can come back", async () => {
    sets = [
      set("s1", "Opener", 0, 4000, { state: "made", project_id: "one" }),
      set("s2", "Marisol", 3800, 8000, { state: "failed", error_code: "disk_full" }),
      set("s3", "Closer", 7900, 9900, { state: "removed", project_id: "gone" }),
    ];
    a.putBackSet.mockImplementation(async () => ({ sets }));
    await open();
    expect(within(panel()).getByRole("link", { name: "Open Opener" })).toHaveAttribute("href", "/p/one");
    expect(screen.queryByRole("slider", { name: "Opener, end" })).toBeNull();
    expect(within(panel()).getByText("The disk is full. Free some space, then Try again.")).toBeVisible();
    await userEvent.click(within(panel()).getByRole("button", { name: "Put back" }));
    expect(a.putBackSet).toHaveBeenCalledWith("p1", "s3");
    expect(within(panel()).getByRole("button", { name: "Make 1 project" })).toBeEnabled();
  });

  it("This is one set asks when sets are marked, and the project goes on to its own steps", async () => {
    a.undoEvent.mockImplementation(async () => ((p = { ...p, event: undefined }), { ok: true }));
    await open();
    await userEvent.click(screen.getByRole("button", { name: "This is one set" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "This is one set" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/p/p1/drops"));
  });

  it("a set made meanwhile shows at once", async () => {
    await open();
    sets = [{ ...TWO[0], state: "made", project_id: "one" }, TWO[1]];
    act(() => emit({ type: "project_changed", project_id: "p1" }));
    expect(await within(panel()).findByRole("link", { name: "Open Opener" })).toBeVisible();
  });
});

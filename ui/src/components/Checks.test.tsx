import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { EditView, FlatColour, Project } from "../api/types";
import { PlayheadStore } from "../lib/playhead";
import { useChecks } from "../lib/useChecks";
import { CheckLane, ChecksButton, ChecksPanel } from "./Checks";

afterEach(() => vi.restoreAllMocks());
const flat: FlatColour[] = [{ camera_id: "c1", color: "blue", t: 30 }, { camera_id: "c2", color: "red", t: 31 }, { camera_id: "c3", color: "pink", t: 90 }];
const cameras = ["c1", "c2", "c3"].map((id) => ({ id, label: id.toUpperCase() }));
const project = (checked?: string[]) => ({ id: "p1", cameras, checked }) as unknown as Project;
const own = new Set<string>();
const steps = { save: vi.fn((_l: string, apply: () => Promise<boolean>) => apply()), change: vi.fn() };
const lanes: never[] = [];

function setup(first = project()) {
  const seekTo = vi.fn();
  const speak = vi.fn();
  const playhead = new PlayheadStore();
  const hook = renderHook(({ p }) => useChecks({ project: p, on: true, data: null, edit: null as EditView | null, flat, ownFiles: own, lanes, steps, playhead, seekTo, editMap: vi.fn(), speak }), { initialProps: { p: first } });
  return { ...hook, seekTo, speak, playhead };
}

describe("useChecks", () => {
  it("It's fine: gone at once, on to the next, saved by its key", async () => {
    const put = vi.spyOn(api, "setChecked").mockResolvedValue(project());
    const { result, seekTo, rerender } = setup();
    act(() => result.current.fine(result.current.open[0]));
    await waitFor(() => expect(put).toHaveBeenCalledWith("p1", "colour:c1:blue", true));
    expect(result.current.open.map((c) => c.t)).toEqual([31, 90]);
    expect(result.current.checked).toHaveLength(1);
    expect(seekTo).toHaveBeenLastCalledWith(31);
    rerender({ p: project(["colour:c1:blue"]) });
    act(() => result.current.putBack(result.current.checked[0]));
    await waitFor(() => expect(put).toHaveBeenLastCalledWith("p1", "colour:c1:blue", false));
    expect(result.current.open).toHaveLength(3);
  });
  it("not saved: the line is back, and it says so", async () => {
    vi.spyOn(api, "setChecked").mockRejectedValue(new Error("no"));
    const { result, speak } = setup();
    act(() => result.current.fine(result.current.open[0]));
    await waitFor(() => expect(speak).toHaveBeenCalledWith("Couldn't save that. Try again."));
    expect(result.current.open).toHaveLength(3);
  });
  it("⇧N goes on from the playhead and round again; with nothing left it says no", () => {
    const { result, playhead, seekTo, rerender } = setup();
    playhead.set(50);
    act(() => void result.current.next());
    expect(seekTo).toHaveBeenLastCalledWith(90);
    expect(result.current.shown).toBe(true);
    playhead.set(90);
    act(() => void result.current.next());
    expect(seekTo).toHaveBeenLastCalledWith(30);
    rerender({ p: project(flat.map((f) => `colour:${f.camera_id}:${f.color}`)) });
    expect(result.current.next()).toBe(false);
  });
});

describe("the button, the row and the list", () => {
  it("the button is there only while something is left", () => {
    const { rerender } = render(<ChecksButton n={3} open={false} onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "3 to check" })).toHaveAttribute("aria-expanded", "false");
    rerender(<ChecksButton n={0} open onClick={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("a flag that stands for two goes through them in turn", () => {
    const { result } = setup();
    const onPick = vi.fn();
    const lane = (picked: string | null) => <CheckLane items={result.current.open} picked={picked} view={{ start: 0, end: 100 }} widthPx={1000} onPick={onPick} />;
    const { rerender } = render(lane(null));
    fireEvent.click(screen.getByText("2"));
    expect(onPick.mock.lastCall![0].t).toBe(30);
    rerender(lane("colour:c1:blue"));
    fireEvent.click(screen.getByText("2"));
    expect(onPick.mock.lastCall![0].t).toBe(31);
  });
  it("the picked line has its buttons; one that leaves settles nothing; the empty list says how many were gone through", () => {
    const { result } = setup();
    act(() => result.current.pick(result.current.open[0]));
    const answered = vi.fn();
    const run = vi.fn();
    const acts = () => [{ label: "Open Color", run, leaves: true }, { label: "Fix it", run }];
    const { rerender } = render(<ChecksPanel checks={{ ...result.current, answered }} acts={acts} off={null} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Open Color" }));
    expect(answered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Fix it" }));
    expect([run.mock.calls.length, answered.mock.calls.length]).toEqual([2, 1]);
    expect(screen.getAllByRole("button", { name: "It's fine" })).toHaveLength(1);
    rerender(<ChecksPanel checks={{ ...result.current, open: [], checked: result.current.open }} acts={acts} off="The engine stopped" onClose={() => {}} />);
    expect(screen.getByText("You went through all 3.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Checked/ }));
    expect(screen.getByRole("button", { name: "Put it back" })).toBeDisabled();
  });
});

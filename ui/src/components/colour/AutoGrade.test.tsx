/** Auto grade in the Colour panel: when it can be pressed, what it says of each camera, and its place in the undo history. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoDone, AutoGraded, ColourSettings } from "../../api/types";

vi.mock("../../lib/engine", () => ({ useEngineEvents: () => {}, useEngineLost: () => false }));

import { ApiError, colourApi } from "../../api/client";
import { useColour } from "../../lib/colour";
import { NEW_GRADE } from "../../lib/grading";
import { SettingStepsContext, useSettingHistory, type SettingHistory } from "../../lib/settingSteps";
import { cam, project, rec } from "../../test/fixtures";
import { AutoGrade } from "./AutoGrade";

const P = project({ cameras: [cam("GOPRO 1", [rec("r1")], "c1"), cam("GOPRO 2", [rec("r2")], "c2")] });
const STATE = (n: number) => ({ cameras: { n }, auto: null, match: {} });
const DONE: AutoDone = { reference_id: "c1", chosen: false, cameras: [{ camera_id: "c1", state: "leads", kept: 0, held_dark: false }, { camera_id: "c2", state: "matched", kept: 0, held_dark: false }] };
const filmed = (id: string, ask: string | null = null) => ({ camera_id: id, choice: null, profile: "standard", auto: "standard", name: null, approximate: false, own_file: false, found: null, stale: false, ask });
const settings = (done: AutoDone | null, over: object = {}): ColourSettings =>
  ({ cameras: [filmed("c1"), filmed("c2")], profiles: [], looks: [], look: { name: "natural", strength: 100 }, match: { on: false, curves: {} }, grade: { all: NEW_GRADE, cameras: {}, looks: {} }, files: [], auto: { available: true, done }, ...over }) as ColourSettings;

let view: ColourSettings;
let history: SettingHistory;
let ask: ReturnType<typeof vi.spyOn>;
let put: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  view = settings(null);
  vi.spyOn(colourApi, "get").mockImplementation(async () => view);
  ask = vi.spyOn(colourApi, "autoGrade").mockImplementation(async () => ({ ...(view = settings(DONE)), before: STATE(0), after: STATE(1) }) as AutoGraded);
  put = vi.spyOn(colourApi, "setAuto").mockImplementation(async (_id, s) => (view = settings((s.cameras as { n: number }).n ? DONE : null)));
});

function Block({ blocked }: { blocked: string | null }) {
  const colour = useColour("p1");
  history = useSettingHistory("p1", () => {});
  const cameras = P.cameras.map((camera, i) => ({ camera, n: i + 1, color: "#fff", reuse: false, colour: undefined, blocks: [] }));
  return (
    <SettingStepsContext.Provider value={history}>
      <AutoGrade project={P} colour={colour} cameras={cameras} blocked={blocked} />
    </SettingStepsContext.Provider>
  );
}
const show = async (blocked: string | null = null) => {
  render(<Block blocked={blocked} />);
  return screen.findByRole("region", { name: "Auto grade" });
};

describe("Auto grade", () => {
  it("one press grades every camera, says what each got, and is one step to undo and redo", async () => {
    const block = await show();
    fireEvent.click(within(block).getByRole("button", { name: "Auto grade" }));
    expect(within(block).getByRole("status")).toHaveTextContent("Looking at every camera…");
    const list = await within(block).findByRole("list", { name: "Each camera's grade" });
    expect(within(list).getAllByRole("listitem").map((x) => x.textContent)).toEqual([expect.stringContaining("Others match this"), expect.stringContaining("Matched")]);
    expect(ask).toHaveBeenCalledWith("p1", {});
    expect(history.undoLabel).toBe("Auto grade");
    await act(() => history.undo());
    expect(put).toHaveBeenLastCalledWith("p1", STATE(0));
    await within(block).findByRole("button", { name: "Auto grade" });
    await act(() => history.redo());
    expect(put).toHaveBeenLastCalledWith("p1", STATE(1));
    await within(block).findByText("Matched");
  });

  it("waits for how a camera was filmed", async () => {
    view = settings(null, { cameras: [filmed("c1"), filmed("c2", "gp_log")] });
    const block = await show();
    expect(within(block).getByRole("button", { name: "Auto grade" })).toBeDisabled();
    expect(within(block).getByText("Say how GOPRO 2 was filmed first.")).toBeInTheDocument();
  });

  it("changes made by hand are kept until asked to replace them", async () => {
    view = settings({ ...DONE, cameras: [DONE.cameras[0], { ...DONE.cameras[1], kept: 2 }] });
    const block = await show();
    expect(within(block).getByText("Kept 2 changes you made.")).toBeInTheDocument();
    fireEvent.click(within(block).getByRole("button", { name: "Replace them" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("p1", { replace: true }));
  });

  it("another camera can be the one the others match", async () => {
    view = settings(DONE);
    const block = await show();
    fireEvent.click(within(block).getByRole("button", { name: "Auto grade details" }));
    fireEvent.click(within(within(block).getByRole("radiogroup", { name: "Camera the others match" })).getByRole("radio", { name: "GOPRO 2" }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith("p1", { reference_id: "c2" }));
  });

  it("Remove takes it off, as a step", async () => {
    view = settings(DONE);
    vi.spyOn(colourApi, "removeAuto").mockImplementation(async () => ({ ...(view = settings(null)), before: STATE(1), after: STATE(0) }) as AutoGraded);
    const block = await show();
    fireEvent.click(within(block).getByRole("button", { name: "Remove" }));
    await within(block).findByRole("button", { name: "Auto grade" });
    expect(history.undoLabel).toBe("Remove auto grade");
  });

  it("says why it couldn't, and records nothing", async () => {
    ask.mockRejectedValueOnce(new ApiError(409, "nothing_to_see", "There's too little picture during the music to grade by."));
    const block = await show();
    fireEvent.click(within(block).getByRole("button", { name: "Auto grade" }));
    expect(await within(block).findByRole("alert")).toHaveTextContent("There's too little picture during the music to grade by.");
    expect(history.undoLabel).toBeNull();
    ask.mockRejectedValueOnce(new Error("lost"));
    fireEvent.click(within(block).getByRole("button", { name: "Auto grade" }));
    await waitFor(() => expect(within(block).getByRole("alert")).toHaveTextContent("Couldn't grade the cameras. Try again."));
  });

  it("can't be pressed while the project is read only", async () => {
    const block = await show("Another window has it open.");
    expect(within(block).getByRole("button", { name: "Auto grade" })).toBeDisabled();
  });
});

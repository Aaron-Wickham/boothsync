import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, colourApi } from "../api/client";
import type { CameraColour, ColorProfile, ColourSettings } from "../api/types";
import { filmedValue, useColour } from "../lib/colour";
import { SettingStepsContext, useSettingHistory, type SettingHistory } from "../lib/settingSteps";
import { fileSize, saveTime } from "../lib/exportVideo";
import { ToastProvider } from "../ui/Toast";
import { CameraColourSetting } from "./CameraColour";

const state = (over: Partial<CameraColour> = {}): CameraColour => ({ camera_id: "c1", choice: null, profile: "gp_log", auto: "gp_log", name: "GP-Log", approximate: true, own_file: false, found: null, stale: false, ...over });
const settings = (over: Partial<ColourSettings> = {}): ColourSettings => ({
  cameras: [state()],
  profiles: [
    { id: "gp_log", name: "GP-Log", approximate: true, own_file: null, maker: "GoPro", tested: true },
    { id: "gp_log2", name: "GP-Log2", approximate: false, own_file: null, maker: "GoPro", tested: false },
    { id: "dlog_m", name: "D-Log M", approximate: true, own_file: null, maker: "DJI", tested: true },
    { id: "nlog", name: "N-Log", approximate: false, own_file: null, maker: "Nikon", tested: false },
    { id: "log", name: "Another log", approximate: true, own_file: null, maker: null, tested: false },
  ],
  looks: [
    { name: "natural", label: "Natural", saturation: 1, bend: [0, 0, 0], contrast: 0 },
  ],
  look: { name: "natural", strength: 100 },
  match: { on: false, curves: {} },
  ...over,
});

let view: ColourSettings;
beforeEach(() => {
  vi.restoreAllMocks();
  view = settings();
  vi.spyOn(colourApi, "get").mockImplementation(async () => view);
});

function Setting() {
  const colour = useColour("p1");
  const s = colour.view?.cameras[0];
  return s ? <CameraColourSetting projectId="p1" state={s} label="GOPRO 1" colour={colour} /> : null;
}
const show = (el: React.ReactElement) => render(<ToastProvider>{el}</ToastProvider>);

describe("how a camera was filmed", () => {
  it("says in plain words that it is log, and that the conversion is approximate", async () => {
    show(<Setting />);
    expect(await screen.findByText("Filmed flat (log). BoothSync adds the normal color back.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Auto" })).toBeChecked();
    expect(screen.getByText("Approximate")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "GOPRO 1, which log" })).toBeNull();
  });

  it("a conversion that was tried on real clips says Tested", async () => {
    view = settings({ cameras: [state({ tested: true })] });
    show(<Setting />);
    expect(await screen.findByText("Tested")).toBeInTheDocument();
    expect(screen.queryByText("Approximate")).toBeNull();
    expect(filmedValue(state({ tested: true })).say).toBe("GP-Log · tested");
  });

  it("a maker's file that flattens strong color says so, with one way back", async () => {
    view = settings({ cameras: [state({ own_file: true, file_clips: true, approximate: false })] });
    const file = vi.spyOn(colourApi, "setFile").mockResolvedValue({ ...settings(), replaced: "k0" });
    show(<Setting />);
    expect(await screen.findByText("Your color file flattens strong colors.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use BoothSync's conversion" })); // the only one of that name
    await waitFor(() => expect(file).toHaveBeenCalledWith("p1", "gp_log", null));
  });

  it("Normal and Log are one press; Log then offers each kind", async () => {
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async (_p, _c, profile) => (view = settings({ cameras: [state({ choice: profile, profile: profile ?? "gp_log", name: profile === "standard" ? null : "GP-Log" })] })));
    show(<Setting />);
    fireEvent.click(await screen.findByRole("radio", { name: "Normal" }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith("p1", "c1", "standard"));
    expect(await screen.findByText("Filmed in normal color.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Log" }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith("p1", "c1", "gp_log")); // what its file says
    const kinds = await screen.findByRole("radiogroup", { name: "GOPRO 1, which log" }); // the maker's own, not all of them
    expect(within(kinds).getAllByRole("radio").map((r) => r.textContent)).toEqual(["GP-Log", "GP-Log2"]);
    const makers = screen.getByRole("radiogroup", { name: "GOPRO 1, whose camera" });
    expect(within(makers).getByRole("radio", { name: "GoPro" })).toBeChecked();
    fireEvent.click(within(makers).getByRole("radio", { name: "DJI" }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith("p1", "c1", "dlog_m")); // a maker's first log
  });

  it("a maker with one log offers nothing more, and says it hasn't been tested", async () => {
    view = settings({ cameras: [state({ choice: "nlog", profile: "nlog", name: "N-Log", approximate: false })] });
    show(<Setting />);
    expect(await screen.findByText("Not tested with this camera yet")).toBeInTheDocument();
    expect(screen.getByText("Exact")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "GOPRO 1, which log" })).toBeNull();
  });

  it("an older project's log camera asks once, with one button", async () => {
    view = settings({ cameras: [state({ profile: "standard", name: null, found: "gp_log" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockResolvedValue(settings());
    show(<Setting />);
    fireEvent.click(await screen.findByRole("button", { name: "Add its color" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", null));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add its color" })).toBeNull());
  });

  it("with two cameras or more, the one button matches them too", async () => {
    view = settings({ cameras: [state({ profile: "standard", name: null, found: "dlog_m" }), state({ camera_id: "c2" })] });
    let answer = () => {};
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(() => new Promise((done) => (answer = () => done(settings()))));
    show(<Setting />);
    fireEvent.click(await screen.findByRole("button", { name: "Add color and match" }));
    expect(await screen.findByRole("button", { name: "Matching…" })).toBeDisabled();
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", null, { match: true }));
    act(answer);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Matching…" })).toBeNull());
  });

  it("asks when the files don't say how they were filmed, and one press answers", async () => {
    view = settings({ cameras: [state({ profile: "standard", auto: "standard", name: null, ask: "standard" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async () => (view = settings({ cameras: [state({ choice: "standard", profile: "standard", name: null, ask: null })] })));
    show(<Setting />);
    expect(await screen.findByText("Check: its files don't say how it was filmed. Is the color right?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Yes, it's right" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", "standard", { asked: true }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Yes, it's right" })).toBeNull());
  });

  it("footage that looks like log is asked about as log", async () => {
    view = settings({ cameras: [state({ profile: "log", auto: "log", name: "Other log", ask: "log" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockResolvedValue(settings());
    show(<Setting />);
    fireEvent.click(await screen.findByRole("button", { name: "No, normal" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", "standard", { asked: true }));
  });

  it("takes the maker's own color file, and says so when it can't be used", async () => {
    vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/gopro.cube"] } as never);
    const file = vi.spyOn(colourApi, "setFile").mockRejectedValueOnce(new ApiError(0, "network", "")).mockRejectedValueOnce(new ApiError(400, "bad_colour_file", "That file can't be used: it is empty.")).mockResolvedValue({ ...settings({ cameras: [state({ own_file: true, approximate: false })] }), replaced: null });
    show(<Setting />);
    const choose = await screen.findByRole("button", { name: "Choose GoPro's color file…" });
    fireEvent.click(choose);
    expect(await screen.findByText(/^BoothSync isn't responding/)).toBeInTheDocument();
    expect(screen.queryByText(/isn't a color file/)).toBeNull();
    fireEvent.click(choose);
    expect(await screen.findByText("That isn't a color file BoothSync can use. Try the .cube version.")).toBeInTheDocument();
    fireEvent.click(choose);
    await waitFor(() => expect(file).toHaveBeenLastCalledWith("p1", "gp_log", "/x/gopro.cube"));
    expect(await screen.findByText("Your color file")).toBeInTheDocument();
  });
});

describe("undo of how a camera was filmed", () => {
  let steps: SettingHistory;
  const failed = vi.fn();
  function WithSteps({ recs }: { recs?: { id: string; color_override: ColorProfile | null }[] }) {
    steps = useSettingHistory("p1", failed);
    const colour = useColour("p1");
    const s = colour.view?.cameras[0];
    return <SettingStepsContext.Provider value={steps}>{s && <CameraColourSetting projectId="p1" state={s} label="GOPRO 1" colour={colour} recs={recs} />}</SettingStepsContext.Provider>;
  }
  const undo = async () => {
    await waitFor(() => expect(steps.undoLabel).not.toBeNull());
    await act(async () => void (await steps.undo()));
    expect(steps.undoLabel).toBeNull();
  };

  it("Add color and match: one step puts back the color it had, and the match", async () => {
    view = settings({ cameras: [state({ profile: "standard", name: null, found: "dlog_m" }), state({ camera_id: "c2" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockResolvedValue(settings());
    const match = vi.spyOn(api, "patchColour").mockResolvedValue({} as never);
    show(<WithSteps />);
    fireEvent.click(await screen.findByRole("button", { name: "Add color and match" }));
    await undo();
    expect(set).toHaveBeenLastCalledWith("p1", "c1", "standard");
    expect(match).toHaveBeenCalledWith("p1", { on: false });
  });

  it("an answer to its question is taken back, for only the clips it was for", async () => {
    view = settings({ cameras: [state({ profile: "standard", auto: "standard", name: null, ask: "standard" })] });
    vi.spyOn(colourApi, "setCamera").mockResolvedValue(settings());
    const clip = vi.spyOn(api, "setColor").mockResolvedValue({} as never);
    show(<WithSteps recs={[{ id: "r1", color_override: null }, { id: "r2", color_override: "gp_log" }]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Yes, it's right" }));
    await undo();
    expect(clip.mock.calls).toEqual([["p1", "r1", null]]);
  });

  describe("the user's own color file", () => {
    /** the engine's side: the file in use, and the ones it keeps for an undo */
    let used: string | null;
    let kept: string[];
    const answer = (to: string | null) => {
      const replaced = used === null ? null : `k${kept.push(used) - 1}`;
      used = to;
      view = settings({ cameras: [state({ own_file: used !== null })] });
      return { ...view, replaced };
    };
    beforeEach(() => {
      kept = [];
      vi.spyOn(colourApi, "setFile").mockImplementation(async (_p, _l, path) => answer(path));
      vi.spyOn(colourApi, "putOwnFileBack").mockImplementation(async (_p, _l, id) => answer(kept[Number(id.slice(1))]));
    });
    const step = async (dir: "undo" | "redo") => act(async () => void (await steps[dir]()));

    it("one from an earlier session, stopped: undo puts it back, redo stops it again", async () => {
      used = "last week's.cube";
      view = settings({ cameras: [state({ own_file: true })] });
      show(<WithSteps />);
      fireEvent.click(await screen.findByRole("button", { name: "Use BoothSync's conversion" }));
      await waitFor(() => expect(steps.undoLabel).toBe("Use BoothSync's conversion"));
      expect(used).toBeNull();
      await step("undo");
      expect(used).toBe("last week's.cube");
      expect(await screen.findByRole("button", { name: "Use BoothSync's conversion" })).toBeInTheDocument();
      await step("redo");
      expect(used).toBeNull();
      await step("undo");
      expect(used).toBe("last week's.cube");
    });

    it("one picked over another: undo puts the other back, redo the new one", async () => {
      used = null;
      vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/gopro.cube"] } as never);
      show(<WithSteps />);
      const choose = await screen.findByRole("button", { name: "Choose GoPro's color file…" });
      used = "another project's.cube"; // chosen elsewhere since this screen was read
      fireEvent.click(choose);
      await waitFor(() => expect(steps.undoLabel).toBe("Use your color file"));
      expect(used).toBe("/x/gopro.cube");
      await step("undo");
      expect(used).toBe("another project's.cube");
      await step("redo");
      expect(used).toBe("/x/gopro.cube");
    });

    it("the first one: undo goes back to none", async () => {
      used = null;
      vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/gopro.cube"] } as never);
      show(<WithSteps />);
      fireEvent.click(await screen.findByRole("button", { name: "Choose GoPro's color file…" }));
      await waitFor(() => expect(steps.undoLabel).toBe("Use your color file"));
      await step("undo");
      expect(used).toBeNull();
      await step("redo");
      expect(used).toBe("/x/gopro.cube");
    });

    it("a copy the engine no longer has: the step goes, and says it was removed", async () => {
      used = "last week's.cube";
      view = settings({ cameras: [state({ own_file: true })] });
      vi.mocked(colourApi.putOwnFileBack).mockRejectedValue(new ApiError(404, "file_gone", ""));
      show(<WithSteps />);
      fireEvent.click(await screen.findByRole("button", { name: "Use BoothSync's conversion" }));
      await waitFor(() => expect(steps.undoLabel).toBe("Use BoothSync's conversion"));
      await step("undo");
      expect(steps.undoLabel).toBeNull();
      expect(failed).toHaveBeenCalledWith("undo", "Use BoothSync's conversion", true);
    });
  });
});

describe("the MP4's words", () => {
  it("says size and time plainly", () => {
    expect([fileSize(4.42e9), fileSize(12.6e9), fileSize(8.5e8)]).toEqual(["4.4 GB", "13 GB", "850 MB"]);
    expect([saveTime(20), saveTime(1500), saveTime(4200), saveTime(3600)]).toEqual(["1 min", "25 min", "1 h 10 min", "1 h"]);
  });
});

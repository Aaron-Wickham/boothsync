import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, colourApi } from "../api/client";
import type { CameraColour, ColourSettings } from "../api/types";
import { lookCurve, lookMatrix, useColour } from "../lib/colour";
import { fileSize, saveTime, sizeOptions } from "../lib/exportVideo";
import { ToastProvider } from "../ui/Toast";
import { CameraColourSetting } from "./CameraColour";
import { ColourFilters, filterRules } from "./ColourFilters";
import { ColourLooks } from "./ColourLooks";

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
    { name: "mono", label: "Black and white", saturation: 0, bend: [0, 0, 0], contrast: 0.22 },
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
function Looks() {
  const colour = useColour("p1");
  return <ColourLooks projectId="p1" colour={colour} />;
}
const show = (el: React.ReactElement) => render(<ToastProvider>{el}</ToastProvider>);

describe("how a camera was filmed", () => {
  it("says in plain words that it is log, and that the conversion is approximate", async () => {
    show(<Setting />);
    expect(await screen.findByText("Filmed flat (log). BoothSync adds the normal colour back.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Auto" })).toBeChecked();
    expect(screen.getByText("Approximate")).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "GOPRO 1, which log" })).toBeNull();
  });

  it("Normal and Log are one press; Log then offers each kind", async () => {
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async (_p, _c, profile) => (view = settings({ cameras: [state({ choice: profile, profile: profile ?? "gp_log", name: profile === "standard" ? null : "GP-Log" })] })));
    show(<Setting />);
    fireEvent.click(await screen.findByRole("radio", { name: "Normal" }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith("p1", "c1", "standard"));
    expect(await screen.findByText("Filmed in normal colour.")).toBeInTheDocument();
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
    fireEvent.click(await screen.findByRole("button", { name: "Add its colour" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", null));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add its colour" })).toBeNull());
  });

  it("with two cameras or more, the one button matches them too", async () => {
    view = settings({ cameras: [state({ profile: "standard", name: null, found: "dlog_m" }), state({ camera_id: "c2" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(() => new Promise((done) => setTimeout(() => done(settings()), 100)));
    show(<Setting />);
    fireEvent.click(await screen.findByRole("button", { name: "Add colour and match" }));
    expect(await screen.findByRole("button", { name: "Matching…" })).toBeDisabled();
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", null, { match: true }));
  });

  it("asks when the files don't say how they were filmed, and one press answers", async () => {
    view = settings({ cameras: [state({ profile: "standard", auto: "standard", name: null, ask: "standard" })] });
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async () => (view = settings({ cameras: [state({ choice: "standard", profile: "standard", name: null, ask: null })] })));
    show(<Setting />);
    expect(await screen.findByText("Check: its files don't say how it was filmed. Is the colour right?")).toBeInTheDocument();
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

  it("takes the maker's own colour file, and says so when it can't be used", async () => {
    vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/gopro.cube"] } as never);
    const file = vi.spyOn(colourApi, "setFile").mockRejectedValueOnce(new Error("bad")).mockResolvedValue(settings({ cameras: [state({ own_file: true, approximate: false })] }));
    show(<Setting />);
    const choose = await screen.findByRole("button", { name: "Choose GoPro's colour file…" });
    fireEvent.click(choose);
    expect(await screen.findByText("That isn't a colour file BoothSync can use. Try the .cube version.")).toBeInTheDocument();
    fireEvent.click(choose);
    await waitFor(() => expect(file).toHaveBeenLastCalledWith("p1", "gp_log", "/x/gopro.cube"));
    expect(await screen.findByText("Your colour file")).toBeInTheDocument();
  });
});

describe("the look", () => {
  it("is a tile per look; strength only once one is chosen", async () => {
    const set = vi.spyOn(colourApi, "setLook").mockImplementation(async () => (view = settings({ look: { name: "mono", strength: 100 } })));
    show(<Looks />);
    const tiles = await screen.findByRole("radiogroup", { name: "Look" });
    expect(within(tiles).getByRole("radio", { name: "Natural" })).toBeChecked();
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(within(tiles).getByRole("radio", { name: "Black and white" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", { name: "mono", strength: 100 }));
    expect(await screen.findByRole("slider", { name: "Look strength" })).toHaveValue("100");
  });

  it("draws the engine's own maths", () => {
    const [natural, mono] = settings().looks;
    expect(lookMatrix(natural, 100)).toEqual([1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]);
    expect(lookMatrix(mono, 100).slice(0, 3)).toEqual([0.2126, 0.7152, 0.0722]);
    const curve = lookCurve(mono, 100, 0);
    expect([curve[0], curve[32]]).toEqual([0, 1]);
    expect(curve[24]).toBeCloseTo(0.75 + 0.22 * 4 * 0.75 * 0.25 * (0.75 - 0.42), 6); // boothsync/looks.py s_curve
    expect(lookCurve(mono, 0, 0)[24]).toBe(0.75);
  });

  it("filters only when there is something to draw", () => {
    const { container, rerender } = render(<ColourFilters view={settings()} />);
    expect(container.querySelector("filter")).toBeNull();
    rerender(<ColourFilters view={settings({ look: { name: "mono", strength: 50 } })} />);
    expect(container.querySelectorAll("filter")).toHaveLength(1);
    expect(container.querySelectorAll("feColorMatrix")).toHaveLength(1);
    expect(filterRules("x", ["c1"])).toBe('[data-camera="c1"] { filter: url("#x-c1"); }');
  });
});

describe("the MP4's words", () => {
  it("offers the project's size first and never the same size twice", () => {
    expect(sizeOptions(1080, "project").map((o) => [o.value, o.label])).toEqual([["project", "1080p"], ["2160", "4K"]]);
    expect(sizeOptions(2160, "project").map((o) => o.label)).toEqual(["4K", "1080p"]);
    expect(sizeOptions(1440, "project").map((o) => o.label)).toEqual(["1440p", "1080p", "4K"]);
    expect(sizeOptions(1080, "1080").map((o) => o.value)).toEqual(["1080", "2160"]);
  });
  it("says size and time plainly", () => {
    expect([fileSize(4.42e9), fileSize(12.6e9), fileSize(8.5e8)]).toEqual(["4.4 GB", "13 GB", "850 MB"]);
    expect([saveTime(20), saveTime(1500), saveTime(4200), saveTime(3600)]).toEqual(["1 min", "25 min", "1 h 10 min", "1 h"]);
  });
});

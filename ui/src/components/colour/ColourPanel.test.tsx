/** The Colour step's panel: matching, what is graded (the whole set or a camera), and each tool, with what is sent to the engine. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisData, CameraColour, ColourSettings, ColourView, ExportView, Grade, GradePreset, Shot } from "../../api/types";

vi.mock("../../lib/engine", () => ({ useEngineEvents: () => {}, useEngineLost: () => false }));

import { api, ApiError, colourApi } from "../../api/client";
import { useColour } from "../../lib/colour";
import { resetGradePresets } from "../../lib/gradePresets";
import { newArea } from "../../lib/areas";
import { copyGrade, NEW_GRADE } from "../../lib/grading";
import { useColourStage } from "../../lib/useColourStage";
import { PlayheadStore } from "../../lib/playhead";
import { SettingStepsContext, useSettingHistory, type SettingHistory } from "../../lib/settingSteps";
import { useExport } from "../../lib/useExport";
import { cam, project, rec, sync } from "../../test/fixtures";
import { ToastProvider } from "../../ui/Toast";
import { holdTimers, pass, quiet } from "../../test/quiet";
import { ColourPanel } from "./ColourPanel";

const P = project({ cameras: [cam("GOPRO 1", [rec("r1")], "c1"), cam("GOPRO 2", [rec("r2")], "c2"), cam("Phone", [rec("r3")], "c3")], sync: { r1: sync("ok"), r2: sync("ok"), r3: sync("ok") } });
const filmed = (id: string): CameraColour => ({ camera_id: id, choice: null, profile: "standard", auto: "standard", name: null, approximate: false, own_file: false, found: null, stale: false });
const settings = (over: Partial<ColourSettings> = {}): ColourSettings => ({
  cameras: ["c1", "c2", "c3"].map(filmed),
  profiles: [
    { id: "gp_log", name: "GP-Log", approximate: true, own_file: null, maker: "GoPro", tested: true },
    { id: "log", name: "Another log", approximate: true, own_file: null, maker: null, tested: false },
  ],
  looks: [
    { name: "natural", label: "Natural", saturation: 1, bend: [0, 0, 0], contrast: 0 },
    { name: "mono", label: "Black and white", saturation: 0, bend: [0, 0, 0], contrast: 0.22 },
  ],
  look: { name: "natural", strength: 100 },
  match: { on: false, curves: {} },
  grade: { all: NEW_GRADE, cameras: {}, looks: {} },
  files: [],
  ...over,
});

let view: ColourSettings;
let colour: ColourView;
const exportView = () => ({ status: "ready", blocked_reason: null, colour }) as unknown as ExportView;
const a = { patchColour: vi.fn() };
let setGrade: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  resetGradePresets();
  view = settings();
  playhead = new PlayheadStore(12);
  cuts = SHOTS;
  colour = { on: false, reference_id: "c1", cameras: [] };
  vi.spyOn(colourApi, "get").mockImplementation(async () => view);
  vi.spyOn(colourApi, "flat").mockResolvedValue([]);
  vi.spyOn(api, "getExport").mockImplementation(async () => exportView());
  a.patchColour = vi.spyOn(api, "patchColour") as never;
  setGrade = vi.spyOn(colourApi, "setGrade").mockImplementation(async (_p, level, g0: Grade | null) => {
    const now = view.grade!;
    if (level.end) return (view = { ...view, grade: { ...now, cuts: [{ start: 10, end: 30, locked: true, grade: now.cuts?.[0]?.grade ?? NEW_GRADE, look: null, recs: {}, ...(g0 && { grade_to: g0 }) }] } });
    const g = g0!;
    if (level.section_t !== undefined) return (view = { ...view, grade: { ...now, sections: [{ t: 30, start: 20, end: 40, grade: g, look: null, recs: {} }] } });
    if (level.cut_t !== undefined) return (view = { ...view, grade: { ...now, cuts: [{ start: 10, end: 30, locked: true, grade: g, look: null, recs: {} }] } });
    return (view = { ...view, grade: level.camera_id == null ? { ...now, all: g } : { ...now, cameras: { ...now.cameras, [level.camera_id]: g } } });
  });
});

/** two cuts, over two sections whose line is inside the first */
const SHOTS = [
  { start: 10, end: 30, camera_id: "c2", recording_id: "r2", locked: false, cut: "beat", flags: [], effects: [] },
  { start: 30, end: 40, camera_id: "c1", recording_id: "r1", locked: true, cut: "beat", flags: [], effects: [] },
] as unknown as Shot[];
const DATA = { songs: [], drops: [], parts: [{ id: "p0", start: 0, end: 20, kind: "intro", name: null }, { id: "p1", start: 20, end: 40, kind: "drop", name: "Big one" }] } as unknown as AnalysisData;
let playhead: PlayheadStore;
let steps: SettingHistory;
let cuts: Shot[];

function Screen({ blocked = null }: { blocked?: string | null }) {
  steps = useSettingHistory("p1", () => {});
  return (
    <SettingStepsContext.Provider value={steps}>
      <Inner blocked={blocked} />
    </SettingStepsContext.Provider>
  );
}
function Inner({ blocked }: { blocked: string | null }) {
  const c = useColour("p1");
  const exp = useExport("p1", true);
  const stage = useColourStage(true, "p1", () => "c2");
  const cameras = P.cameras.map((camera, i) => ({ camera, n: i + 1, color: "#fff", reuse: false, colour: undefined, blocks: [] }));
  return <ColourPanel project={P} colour={c} exp={exp} stage={stage} cameras={cameras} playhead={playhead} seekTo={(t) => playhead.set(t)} shots={cuts} data={cuts.length ? DATA : null} blocked={blocked} />;
}
const show = (blocked: string | null = null) =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <Screen blocked={blocked} />
      </ToastProvider>
    </MemoryRouter>,
  );
const panel = () => screen.getAllByRole("region", { name: "Color" })[0]; // the Light tool has a section called Colour too
const choose = async (name: string) => fireEvent.click(await screen.findByRole("radio", { name }));
/** a row's button; `tool` opens it, if it isn't the open one */
const row = (name: string) => within(document.querySelector<HTMLElement>(".colour-panel")!).getByRole("button", { name });
const tool = async (name: string) => {
  await screen.findByRole("radiogroup", { name: "What to grade" });
  if (row(name).getAttribute("aria-expanded") !== "true") fireEvent.click(row(name));
};
const match = async () => (show(), await tool("Match color"), await screen.findByRole("switch", { name: "Match camera color" }));
/** the ⋯ menu's Presets row */
const presets = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Grade actions" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Presets" }));
};

describe("the Color panel: how a camera was filmed", () => {
  it("one that has to be asked about starts open; a change is sent, and is one step to take back", async () => {
    view = settings({ cameras: [{ ...filmed("c1"), ask: "standard" }, filmed("c2"), filmed("c3")] });
    const set = vi.spyOn(colourApi, "setCamera").mockImplementation(async () => view);
    show();
    fireEvent.click((await within(await screen.findByRole("region", { name: "How it was filmed" })).findAllByRole("radio", { name: "Graded" }))[0]);
    expect(row("GOPRO 1")).toHaveAccessibleDescription("Needs an answer");
    expect(row("GOPRO 2")).toHaveAccessibleDescription("Normal");
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", "c1", "graded"));
    await waitFor(() => expect(steps.undoLabel).toBe("Change how GOPRO 1 was filmed"));
    await act(async () => void (await steps.undo()));
    expect(set).toHaveBeenLastCalledWith("p1", "c1", null);
    expect(steps.undoLabel).toBeNull();
  });
});

describe("the Color panel: matching", () => {
  const matched: ColourView = {
    on: true,
    reference_id: "c2",
    cameras: [
      { camera_id: "c1", status: "matched", line: "Cooler, a little brighter", lumetri: { temperature: -12, tint: 0, exposure: 0.15 } },
      { camera_id: "c2", status: "reference", line: "The reference: unchanged", lumetri: null },
      { camera_id: "c3", status: "too_little", line: "Not matched: too little to compare", lumetri: null },
    ],
  };

  it("is off by default; switching it on asks the engine and lists each camera in words", async () => {
    a.patchColour.mockImplementation(async () => {
      colour = matched;
      return exportView();
    });
    await match();
    const sw = within(panel()).getByRole("switch", { name: "Match camera color" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(within(panel()).queryByRole("list", { name: "Each camera" })).toBeNull();
    fireEvent.click(sw);
    await waitFor(() => expect(a.patchColour).toHaveBeenCalledWith("p1", { on: true }));
    fireEvent.click(await within(panel()).findByRole("button", { name: "Match details" }));
    const list = within(panel()).getByRole("list", { name: "Each camera" });
    expect(within(list).getByText("Cooler, a little brighter")).toBeInTheDocument();
    expect(within(list).getByText("Not matched: too little to compare")).toBeInTheDocument();
    expect(within(within(panel()).getByRole("radiogroup", { name: "Reference camera" })).getByRole("radio", { name: "GOPRO 2" })).toHaveAttribute("aria-checked", "true");
  });

  it("Match to sends the reference; Compare cameras shows each camera at one moment, Before or Matched", async () => {
    colour = matched;
    a.patchColour.mockImplementation(async () => exportView());
    await match();
    fireEvent.click(await within(panel()).findByRole("button", { name: "Match details" }));
    fireEvent.click(within(within(panel()).getByRole("radiogroup", { name: "Reference camera" })).getByRole("radio", { name: "GOPRO 1" }));
    await waitFor(() => expect(a.patchColour).toHaveBeenCalledWith("p1", { reference_id: "c1" }));
    fireEvent.click(within(panel()).getByRole("button", { name: "Compare cameras" }));
    const dlg = screen.getByRole("dialog", { name: "Compare cameras" });
    const img = within(dlg).getByRole("img", { name: "GOPRO 1, matched" });
    expect(img.getAttribute("src")).toBe("/api/projects/p1/export/colour/frame?camera_id=c1&moment=8&matched=true");
    fireEvent.click(within(dlg).getByRole("radio", { name: "Before" }));
    expect(within(dlg).getByRole("img", { name: "GOPRO 1, as filmed" }).getAttribute("src")).toContain("moment=8&matched=false");
    // the 16 measured moments are a strip of pictures to click, not an Earlier / Later stepper
    expect(within(dlg).queryByRole("button", { name: /moment/i })).toBeNull();
    const moments = within(within(dlg).getByRole("radiogroup", { name: "Moment" })).getAllByRole("radio");
    expect(moments).toHaveLength(16);
    expect(moments[8]).toBeChecked();
    expect(moments[8].querySelector("img")?.getAttribute("src")).toContain("moment=8");
    fireEvent.click(moments[9]);
    expect(within(dlg).getByRole("img", { name: "GOPRO 1, as filmed" }).getAttribute("src")).toContain("moment=9");
    expect(moments[9]).toBeChecked();
    expect(dlg).toHaveTextContent("Moment 10 of 16");
    // ← → move along the strip
    fireEvent.keyDown(moments[9], { key: "ArrowLeft" });
    expect(within(dlg).getByRole("img", { name: "GOPRO 1, as filmed" }).getAttribute("src")).toContain("moment=8");
    fireEvent.click(moments[9]);
    let status = 404;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status })));
    fireEvent.error(within(dlg).getByRole("img", { name: "Phone, as filmed" }));
    expect(await within(dlg).findByText("No picture from this camera here.")).toBeInTheDocument();
    // a picture that couldn't be read says so, with a way to ask again
    status = 500;
    fireEvent.error(within(dlg).getByRole("img", { name: "GOPRO 2, as filmed" }));
    expect(await within(dlg).findByText("Couldn't load this picture.")).toBeInTheDocument();
    fireEvent.click(within(dlg).getByRole("button", { name: "Try again" }));
    expect(within(dlg).getByRole("img", { name: "GOPRO 2, as filmed" })).toBeInTheDocument();
    vi.unstubAllGlobals();
    fireEvent.click(within(dlg).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with the engine gone the switch is off, and nothing says it is measuring", async () => {
    show("BoothSync isn't responding");
    await tool("Match color");
    expect(await screen.findByRole("switch", { name: "Match camera color" })).toBeDisabled();
    expect(screen.queryByText("Measuring each camera…")).toBeNull();
  });
});

describe("the Color panel: Auto grade in Match color's place", () => {
  const has = async (auto: ColourSettings["auto"], on = false) => {
    view = settings({ auto, match: { on, curves: {} } });
    colour = { on, reference_id: "c1", cameras: [] };
    show();
    await screen.findByRole("radiogroup", { name: "What to grade" });
    return [!!screen.queryByRole("region", { name: "Auto grade" }), !!screen.queryByRole("button", { name: "Match color" })];
  };
  it("is Match color alone until this version has Auto grade", async () => expect(await has({ available: false, done: null })).toEqual([false, true]));
  it("is Auto grade alone once it has", async () => expect(await has({ available: true, done: null })).toEqual([true, false]));
  it("holds the tools while it works, also after leaving the step and coming back", async () => {
    await has({ available: true, done: null });
    let answer = (_: unknown) => {};
    vi.spyOn(colourApi, "autoGrade").mockImplementation(() => new Promise((r) => (answer = r as typeof answer)));
    await tool("Light");
    const box = () => screen.getByRole("textbox", { name: "Contrast, number" });
    expect(box()).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Auto grade" }));
    await waitFor(() => expect(box()).toBeDisabled());
    await act(async () => answer({ ...view, before: {}, after: {} }));
    await waitFor(() => expect(box()).toBeEnabled());
  });
  it("is both for a set matched before", async () => expect(await has({ available: true, done: null }, true)).toEqual([true, true]));
});

describe("the Color panel: grading", () => {
  const light = async (name: string, value: string) => {
    const box = await screen.findByRole("textbox", { name: `${name}, number` });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.blur(box);
    await quiet(); // saved, and drawn
  };

  it("grades the whole set until a camera is chosen; a camera starts on the one that is showing", async () => {
    show();
    await tool("Light");
    await light("Contrast", "20");
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, expect.objectContaining({ contrast: 20 })));
    fireEvent.click(screen.getByRole("radio", { name: "Camera" }));
    expect(within(panel()).getAllByText("GOPRO 2").length).toBeGreaterThan(0);
    await light("Shadows", "15");
    // the camera's own numbers, on top of the set's: the set's 20 isn't copied into it
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: "c2" }, expect.objectContaining({ shadows: 15, contrast: 0 })));
  });

  it("a section and a cut are the ones under the playhead, by name, and their changes go there", async () => {
    show();
    await tool("Light");
    fireEvent.click(screen.getByRole("radio", { name: "Section" }));
    expect(within(panel()).getByText("Intro 1")).toBeInTheDocument();
    act(() => playhead.set(25));
    expect(within(panel()).getByText("Big one")).toBeInTheDocument();
    await light("Contrast", "20");
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { section_t: 30 }, expect.objectContaining({ contrast: 20 })));
    fireEvent.click(screen.getByRole("radio", { name: "This cut" }));
    expect(within(panel()).getByText("Cut 1")).toBeInTheDocument();
    expect(within(panel()).getAllByText("GOPRO 2").length).toBeGreaterThan(0);
    await light("Shadows", "15");
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { cut_t: 20 }, expect.objectContaining({ shadows: 15, contrast: 0 })));
    act(() => playhead.set(35));
    expect(within(panel()).getByText("Cut 2")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Shadows, number" })).toHaveValue("0");
    act(() => playhead.set(50));
    expect(within(panel()).getByText("No cut here. Move the playhead onto one.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Shadows, number" })).toBeDisabled();
  });

  it("undoing a cut's first grade gives its lock back as it was", async () => {
    show();
    await tool("Light");
    fireEvent.click(screen.getByRole("radio", { name: "This cut" }));
    await light("Shadows", "15");
    await waitFor(() => expect(steps.undoLabel).toBe("Shadows"));
    await light("Shadows", "25"); // locked by the first: undoing the second leaves that
    await waitFor(() => expect(setGrade).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(steps.undoAt).not.toBeNull());
    await act(async () => void (await steps.undo()));
    expect(setGrade).toHaveBeenLastCalledWith("p1", { cut_t: 20 }, expect.objectContaining({ shadows: 15 }), { locked: true });
    await act(async () => void (await steps.undo()));
    expect(setGrade).toHaveBeenLastCalledWith("p1", { cut_t: 20 }, NEW_GRADE, { locked: false });
  });

  it("before there are cuts and sections, those two can't be chosen", async () => {
    cuts = [];
    show();
    expect(await screen.findByRole("radio", { name: "Section" })).toBeDisabled();
    expect(screen.getByRole("radio", { name: "This cut" })).toBeDisabled();
  });

  it("a number typed too high is held at the end", async () => {
    show();
    await tool("Light");
    await light("Exposure", "9");
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, expect.objectContaining({ exposure: 3 })));
  });

  it("a row per tool says what it changes, at every level, and one is open at a time", async () => {
    const changed: Grade = { ...NEW_GRADE, exposure: 1, contrast: 20, wheels: { shadows: { x: 0.1, y: 0, level: 0 } }, colours: { blue: { hue: 267.8, shade: 0, saturation: -30, brightness: 0, range: 40 }, skin: { hue: 53.9, shade: 5, saturation: 0, brightness: 0, range: 40 } }, areas: [newArea("oval")], detail: { ...NEW_GRADE.detail, noise: 30 }, off: ["wheels"] };
    view = settings({ look: { name: "mono", strength: 80 }, grade: { all: changed, cameras: {}, looks: {} } });
    show();
    await screen.findByRole("radiogroup", { name: "What to grade" });
    const says = () => ["Look", "Light", "Wheels", "Curves", "Colors", "Areas", "Detail"].map((n) => document.getElementById(row(n).getAttribute("aria-describedby")!)!.textContent);
    expect(says()).toEqual(["Black and white · 80%", "Exposure, contrast", "Off", "Not changed", "Blue, skin", "1 area", "Less noise"]);
    const open = () => screen.getAllByRole("button", { expanded: true }).map((b) => b.querySelector(".ui-sum-title")?.textContent).filter(Boolean);
    expect(open()).toEqual(["Look"]);
    await tool("Curves");
    expect(open()).toEqual(["Curves"]);
    // a camera has none of its own yet
    await choose("Camera");
    expect(says()).toEqual(["Same as the set", ...Array(6).fill("Not changed")]);
    expect(open()).toEqual(["Curves"]);
  });

  it("a closed tool can be reset from its row", async () => {
    view = settings({ grade: { all: { ...NEW_GRADE, exposure: 1 }, cameras: {}, looks: {} } });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Reset Light" }));
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, NEW_GRADE));
    expect(row("Light")).toHaveAttribute("aria-expanded", "false");
  });

  it("a tool in use can be turned off to compare, and reset", async () => {
    view = settings({ grade: { all: { ...NEW_GRADE, exposure: 1 }, cameras: {}, looks: {} } });
    show();
    await tool("Light");
    fireEvent.click(await screen.findByRole("button", { name: "Turn Light off" }));
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, expect.objectContaining({ exposure: 1, off: ["light"] })));
    fireEvent.click(await screen.findByRole("button", { name: "Reset Light" }));
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, NEW_GRADE));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Reset Light" })).toBeNull());
  });

  it("a color is picked, then moved", async () => {
    show();
    await tool("Colors");
    fireEvent.click(await screen.findByRole("button", { name: "Blue" }));
    await light("Saturation", "-30");
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, expect.objectContaining({ colours: { blue: { hue: 267.8, shade: 0, saturation: -30, brightness: 0, range: 40 } } })));
    expect(await screen.findByRole("button", { name: "Blue, changed" })).toHaveAttribute("aria-pressed", "true");
  });

  it("an area is added, lit and taken away, on what is being graded", async () => {
    show();
    await tool("Areas");
    fireEvent.click(screen.getByRole("button", { name: "Add: Oval" }));
    await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ exposure: 0, areas: [{ shape: "oval", x: 0.5, exposure: 0 }] }));
    await light("Exposure", "1");
    await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ exposure: 0, areas: [{ shape: "oval", exposure: 1 }] }));
    fireEvent.click(await screen.findByRole("button", { name: "Add: Oval" }));
    expect(await screen.findByRole("radio", { name: "Oval 2" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Oval" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Oval" }));
    await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ areas: [{ exposure: 0 }] }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset Areas" }));
    await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ areas: [] }));
  });

  describe("an area follows the DJ", () => {
    const onScreen = () => {
      const page = document.createElement("div");
      page.innerHTML = '<div class="video-grid program"><div class="tile on-air"><video></video><canvas class="colour-canvas" data-draft="r2:preview"></canvas></div></div>';
      page.querySelector("video")!.currentTime = 12.5;
      document.body.append(page);
      return () => page.remove();
    };
    const missing = (error: string) => new ApiError(404, error, error);
    let off = () => {};
    beforeEach(() => {
      off = onScreen();
      view.grade!.all = { ...NEW_GRADE, areas: [{ ...newArea("oval"), exposure: 1 }] };
    });
    afterEach(() => off());

    it("from where they are now, and stays put again where it has got to", async () => {
      const dj = vi.spyOn(api, "djAt").mockResolvedValue({ x: 0.4, y: 0.3 });
      show();
      await tool("Areas");
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ" }));
      await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ areas: [{ x: 0.5, y: 0.5, follow: [0.4, 0.3] }] }));
      expect(dj).toHaveBeenCalledWith("p1", "r2", 12.5);
      dj.mockResolvedValue({ x: 0.6, y: 0.3 }); // they have gone 0.2 to the right
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ", checked: true }));
      await waitFor(() => expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ areas: [{ x: 0.7, y: 0.5, follow: null }] }));
    });

    it("looks for them first where nobody has, then follows", async () => {
      const dj = vi.spyOn(api, "djAt").mockRejectedValue(missing("no_people"));
      const find = vi.spyOn(api, "findPeople").mockResolvedValue({ jobs: [], no_proxy: [] });
      const framing = vi.spyOn(api, "getFraming").mockResolvedValue({ framing: {}, people: { c2: "running" } } as never);
      show();
      await tool("Areas");
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ" }));
      expect(await screen.findByText("Looking for the DJ on GOPRO 2…")).toBeInTheDocument();
      expect(find).toHaveBeenCalledWith("p1", "c2");
      expect(setGrade).not.toHaveBeenCalled();
      framing.mockResolvedValue({ framing: {}, people: { c2: "done" } } as never);
      dj.mockResolvedValue({ x: 0.4, y: 0.3 });
      await waitFor(() => expect(setGrade.mock.calls.at(-1)?.[2]).toMatchObject({ areas: [{ follow: [0.4, 0.3] }] }));
      expect(screen.queryByText("Looking for the DJ on GOPRO 2…")).toBeNull();
    });

    it("never lands on another area picked while it looks", async () => {
      view.grade!.all = { ...NEW_GRADE, areas: [newArea("oval"), newArea("rectangle")] };
      const dj = vi.spyOn(api, "djAt").mockRejectedValue(missing("no_people"));
      vi.spyOn(api, "findPeople").mockResolvedValue({ jobs: [], no_proxy: [] });
      vi.spyOn(api, "getFraming").mockResolvedValue({ framing: {}, people: { c2: "running" } } as never);
      holdTimers();
      show();
      await tool("Areas");
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ" }));
      await screen.findByText("Looking for the DJ on GOPRO 2…");
      fireEvent.click(within(screen.getByRole("radiogroup", { name: "Area" })).getByRole("radio", { name: "Rectangle" }));
      expect(screen.queryByText("Looking for the DJ on GOPRO 2…")).toBeNull();
      expect(screen.getByRole("switch", { name: "Follow the DJ" })).toBeEnabled();
      dj.mockResolvedValue({ x: 0.4, y: 0.3 });
      await pass(5000); // it asks again every second and a half while it looks
      vi.useRealTimers();
      expect(setGrade).not.toHaveBeenCalled();
    });

    it("stops waiting when the search was canceled", async () => {
      vi.spyOn(api, "djAt").mockRejectedValue(missing("no_people"));
      vi.spyOn(api, "findPeople").mockResolvedValue({ jobs: [], no_proxy: [] });
      vi.spyOn(api, "getFraming").mockResolvedValue({ framing: {}, people: { c2: "none" } } as never);
      show();
      await tool("Areas");
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ" }));
      expect(await screen.findByText("Couldn't look for the DJ on GOPRO 2. Try again.")).toBeInTheDocument();
      expect(screen.getByRole("switch", { name: "Follow the DJ" })).toBeEnabled();
    });

    it("says when they are never on that camera, and when looking failed", async () => {
      const dj = vi.spyOn(api, "djAt").mockRejectedValue(missing("no_dj"));
      show();
      await tool("Areas");
      const follow = await screen.findByRole("switch", { name: "Follow the DJ" });
      fireEvent.click(follow);
      expect(await screen.findByText("The DJ is never seen on GOPRO 2.")).toBeInTheDocument();
      dj.mockRejectedValue(missing("no_people"));
      vi.spyOn(api, "findPeople").mockResolvedValue({ jobs: [], no_proxy: [] });
      vi.spyOn(api, "getFraming").mockResolvedValue({ framing: {}, people: { c2: "failed" } } as never);
      fireEvent.click(follow);
      expect(await screen.findByText("Couldn't look for the DJ on GOPRO 2. Try again.")).toBeInTheDocument();
      expect(setGrade).not.toHaveBeenCalled();
    });

    it("on every camera it is drawn on: the others are looked at too", async () => {
      vi.spyOn(api, "djAt").mockResolvedValue({ x: 0.4, y: 0.3 });
      const find = vi.spyOn(api, "findPeople").mockResolvedValue({ jobs: [], no_proxy: [] });
      show();
      await tool("Areas");
      fireEvent.click(await screen.findByRole("switch", { name: "Follow the DJ" }));
      await waitFor(() => expect(find).toHaveBeenCalledWith("p1", "c1"));
      expect(find).not.toHaveBeenCalledWith("p1", "c2"); // found there already
    });

    it("not a gradient: it has no spot to be on somebody", async () => {
      view.grade!.all = { ...NEW_GRADE, areas: [newArea("gradient")] };
      show();
      await tool("Areas");
      await screen.findByRole("button", { name: "Remove Gradient" });
      expect(screen.queryByRole("switch", { name: "Follow the DJ" })).toBeNull();
    });
  });

  it("four areas is the most", async () => {
    view.grade!.all = { ...NEW_GRADE, areas: Array.from({ length: 4 }, () => newArea("gradient")) };
    show();
    await tool("Areas");
    expect(screen.getByRole("button", { name: "Add: Oval" })).toBeDisabled();
    expect(screen.getAllByRole("radio", { name: /Gradient/ })).toHaveLength(4);
  });

  it("a cut's color can change on its way: each end is graded with the playhead there", async () => {
    show();
    await choose("This cut");
    fireEvent.click(await screen.findByRole("switch", { name: "Change over the cut" }));
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { cut_t: 20, end: true }, NEW_GRADE));
    expect(await screen.findByRole("radio", { name: "End" })).toHaveAttribute("aria-checked", "true");
    expect(playhead.get()).toBeCloseTo(29.95);
    expect(row("Look")).toBeDisabled(); // the same all through
    expect(row("Detail")).toBeDisabled();
    await tool("Light");
    await light("Contrast", "30");
    await waitFor(() => expect(setGrade.mock.calls.at(-1)!.slice(1, 3)).toMatchObject([{ cut_t: 20, end: true }, { contrast: 30 }]));
    await choose("Start");
    expect(playhead.get()).toBeCloseTo(10.01);
    await waitFor(() => expect(row("Look")).toBeEnabled()); // once the end's change is saved
    fireEvent.click(screen.getByRole("switch", { name: "Change over the cut" }));
    await waitFor(() => expect(setGrade.mock.calls.at(-1)!.slice(1, 3)).toEqual([{ cut_t: 20, end: true }, null]));
    await waitFor(() => expect(screen.queryByRole("radio", { name: "End" })).toBeNull());
    await act(async () => void (await steps.undo()));
    expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ contrast: 30 });
  });

  it("at a cut's end Look and Detail aren't open, however it was reached", async () => {
    view.grade!.cuts = [{ start: 10, end: 30, locked: true, grade: NEW_GRADE, grade_to: { ...NEW_GRADE, contrast: 20 }, look: null, recs: {} }];
    show();
    await choose("This cut");
    await choose("End");
    act(() => playhead.set(35)); // a cut with one colour
    await tool("Detail");
    expect(screen.getByRole("textbox", { name: "Grain, number" })).toBeInTheDocument();
    act(() => playhead.set(20));
    expect(screen.queryByRole("textbox", { name: "Grain, number" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Contrast, number" })).toHaveValue("20");
  });

  it("what is changed right after the press is the end's, though the press isn't saved yet", async () => {
    show();
    await choose("This cut");
    await tool("Light");
    let go = () => {};
    const quick = setGrade.getMockImplementation()!;
    setGrade.mockImplementationOnce(async (...args: unknown[]) => (await new Promise<void>((r) => (go = r)), quick(...args)));
    fireEvent.click(await screen.findByRole("switch", { name: "Change over the cut" }));
    expect(screen.getByRole("switch", { name: "Change over the cut" })).toHaveAttribute("aria-checked", "true");
    await light("Contrast", "30");
    await act(async () => go());
    await waitFor(() => expect(setGrade).toHaveBeenCalledTimes(2));
    expect(setGrade.mock.calls[1].slice(1, 3)).toMatchObject([{ cut_t: 20, end: true }, { contrast: 30 }]);
  });

  it("with nothing to copy, save or reset, the ⋯ menu says why on each", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Grade actions" }));
    const menu = await screen.findByRole("menu");
    for (const name of [/^Copy grade/, /^Save as a LUT/, /^Reset every tool/]) {
      const item = within(menu).getByRole("menuitem", { name });
      expect(item).toBeDisabled();
      expect(item).toHaveAccessibleDescription("Nothing is changed here yet");
    }
  });

  it("a grade copied elsewhere is pasted on this level", async () => {
    copyGrade({ ...NEW_GRADE, vibrance: 12 });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Grade actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Paste grade" }));
    await waitFor(() => expect(setGrade).toHaveBeenLastCalledWith("p1", { camera_id: null }, expect.objectContaining({ vibrance: 12 })));
  });

  it("says so when it can't be saved, and shows what is saved", async () => {
    setGrade.mockRejectedValue(new Error("no"));
    show();
    await tool("Light");
    await light("Contrast", "20");
    expect(await screen.findByText("Couldn't save the color. Try again.")).toBeInTheDocument();
  });
});

describe("the Color panel: Detail and presets", () => {
  const night: GradePreset = { id: "g1", name: "Night", grade: { ...NEW_GRADE, exposure: 0.4 }, look: { name: "mono", strength: 100 }, file: null };

  it("Detail is five rows, saved on what is being graded", async () => {
    show();
    await tool("Detail");
    expect(screen.getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual(expect.arrayContaining([expect.stringMatching(/^Sharpen/), expect.stringMatching(/^Less noise/), expect.stringMatching(/^Grain/), expect.stringMatching(/^Fade/), expect.stringMatching(/^Vignette/)]));
    const grain = screen.getByRole("slider", { name: /^Grain/ });
    fireEvent.keyDown(grain, { key: "ArrowRight" });
    fireEvent.change(grain, { target: { value: "20" } });
    fireEvent.keyUp(grain, { key: "ArrowRight" });
    fireEvent.pointerUp(grain);
    await waitFor(() => expect(setGrade).toHaveBeenCalled());
    expect(setGrade.mock.calls.at(-1)![2]).toMatchObject({ detail: { sharpen: 0, noise: 0, fade: 0, vignette: 0 } });
    expect((setGrade.mock.calls.at(-1)![2] as Grade).detail.grain).toBeGreaterThan(0);
  });

  it("a grade is saved under a name, and nothing can be saved before something is changed", async () => {
    vi.spyOn(colourApi, "presets").mockResolvedValue({ presets: [] });
    const save = vi.spyOn(colourApi, "savePreset").mockResolvedValue(night);
    show();
    await presets();
    expect(await screen.findByRole("button", { name: "Save as a preset" })).toBeDisabled();
    view = settings({ grade: { all: night.grade, cameras: {}, looks: {} }, look: night.look! });
    cleanup();
    show();
    await presets();
    fireEvent.click(await screen.findByRole("button", { name: "Save as a preset" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Preset name" }), { target: { value: "Night" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith("p1", { camera_id: null }, "Night"));
    expect(await screen.findByRole("radio", { name: "Night" })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Save as a preset" })).toBeNull();
  });

  it("presets that can't be read say so, with Try again", async () => {
    vi.spyOn(colourApi, "presets").mockRejectedValueOnce(new ApiError(500, "internal", "boom")).mockResolvedValue({ presets: [night] });
    show();
    await presets();
    const say = await screen.findByText("Couldn't load your presets.");
    fireEvent.click(within(say.closest<HTMLElement>(".notice")!).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: "Night" })).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load your presets.")).toBeNull();
  });

  it("one is used in one step, and undo gives back the grade, the look and the project's files", async () => {
    vi.spyOn(colourApi, "presets").mockResolvedValue({ presets: [night] });
    const use = vi.spyOn(colourApi, "usePreset").mockImplementation(async () => ({ ...(view = settings({ grade: { all: night.grade, cameras: {}, looks: {} }, look: night.look! })), added: ["f9"] }));
    const back = vi.spyOn(colourApi, "setGradeAndLook").mockImplementation(async () => (view = settings()));
    const gone = vi.spyOn(colourApi, "removeFile").mockImplementation(async () => (view = settings()));
    show();
    await presets();
    fireEvent.click(await screen.findByRole("radio", { name: "Night" }));
    await waitFor(() => expect(use).toHaveBeenCalledWith("p1", { camera_id: null }, "g1"));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Night" })).toBeChecked());
    await act(async () => void (await steps.undo()));
    expect(back).toHaveBeenCalledWith("p1", { camera_id: null }, NEW_GRADE, { name: "natural", strength: 100 }, undefined);
    expect(gone).toHaveBeenCalledWith("p1", "f9");
    await waitFor(() => expect(screen.getByRole("radio", { name: "Night" })).not.toBeChecked());
  });

  it("removing one asks first", async () => {
    vi.spyOn(colourApi, "presets").mockResolvedValue({ presets: [night] });
    const gone = vi.spyOn(colourApi, "removePreset").mockResolvedValue({ ok: true });
    show();
    await presets();
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Night" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    expect(gone).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("group", { name: "Before this is removed" })).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(gone).toHaveBeenCalledWith("g1"));
    await waitFor(() => expect(screen.queryByRole("radio", { name: "Night" })).toBeNull());
  });
});

describe("the Color panel: looks", () => {
  const file = { id: "f1", name: "Night film.cube", made_for: null, sure: true, missing: false };

  it("is a tile per look; strength only once one is chosen", async () => {
    const set = vi.spyOn(colourApi, "setLook").mockImplementation(async () => (view = settings({ look: { name: "mono", strength: 100 } })));
    show();
    const tiles = await screen.findByRole("radiogroup", { name: "Look" });
    expect(within(tiles).getByRole("radio", { name: "Natural" })).toBeChecked();
    expect(screen.queryByRole("slider", { name: /Look strength/ })).toBeNull();
    fireEvent.click(within(tiles).getByRole("radio", { name: "Black and white" }));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", expect.objectContaining({ name: "mono", strength: 100 })));
    expect((await screen.findAllByRole("slider", { name: /Look strength/ })).length).toBe(1);
  });

  it("a file is added and used at once; one that can't be used is named", async () => {
    vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/Night film.cube", "/x/bad.cube"] } as never);
    const add = vi.spyOn(colourApi, "addFiles").mockResolvedValue({ ...settings({ files: [file] }), added: ["f1"], failed: [{ name: "bad.cube", why: "it is empty" }] } as never);
    const set = vi.spyOn(colourApi, "setLook").mockImplementation(async () => (view = settings({ files: [file] as never, look: { name: "file", file: "f1", strength: 100 } })));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add a LUT" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith("p1", ["/x/Night film.cube", "/x/bad.cube"]));
    await waitFor(() => expect(set).toHaveBeenCalledWith("p1", { name: "file", file: "f1", strength: 100 }));
    expect(await screen.findByText("bad.cube can't be used: it is empty.")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Remove Night film.cube" })).toBeInTheDocument();
  });

  it("a file that was added but couldn't be used: it is there to choose, and the words say that", async () => {
    vi.spyOn(api, "pick").mockResolvedValue({ paths: ["/x/Night film.cube"] } as never);
    vi.spyOn(colourApi, "addFiles").mockResolvedValue({ ...settings({ files: [file] }), added: ["f1"], failed: [] } as never);
    vi.spyOn(colourApi, "setLook").mockRejectedValue(new Error("no"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Add a LUT" }));
    expect(await screen.findByText("Added, but not used yet. Choose it under Look.")).toBeInTheDocument();
    expect(within(screen.getByRole("radiogroup", { name: "Look" })).getByRole("radio", { name: /Night film/ })).toBeInTheDocument();
  });

  it("a cut's own look is used over its section's, and let go again; a file it uses is taken off it first", async () => {
    const look = { name: "file" as const, file: "f1", strength: 100 };
    const cut = { start: 10, end: 30, locked: true, grade: NEW_GRADE, look, recs: {} };
    view = settings({ files: [file] as never, grade: { all: NEW_GRADE, cameras: {}, looks: {}, sections: [], cuts: [cut] } });
    const follow = vi.spyOn(colourApi, "followLook").mockImplementation(async () => (view = settings({ files: [file] as never })));
    const gone = vi.spyOn(colourApi, "removeFile").mockImplementation(async () => (view = settings()));
    show();
    fireEvent.click(await screen.findByRole("radio", { name: "This cut" }));
    expect(screen.getByRole("button", { name: "Same as the section" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Remove Night film.cube" }));
    await waitFor(() => expect(gone).toHaveBeenCalledWith("p1", "f1"));
    expect(follow).toHaveBeenCalledWith("p1", { cut_t: 20 });
    expect(follow.mock.invocationCallOrder[0]).toBeLessThan(gone.mock.invocationCallOrder[0]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Same as the section" })).toBeNull());
  });

  it("a file's guess of what it is made for is said, and changed in one press", async () => {
    view = settings({ files: [{ ...file, sure: false }] as never, look: { name: "file", file: "f1", strength: 80 } });
    const made = vi.spyOn(colourApi, "madeFor").mockImplementation(async () => view);
    show();
    expect(await screen.findByText("The file doesn't say, so this is a guess")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Log footage" }));
    await waitFor(() => expect(made).toHaveBeenCalledWith("p1", "f1", "log"));
  });

  it("says which camera loses detail in strong light, and shows it", async () => {
    vi.spyOn(colourApi, "flat").mockResolvedValue([{ camera_id: "c2", color: "blue", t: 292 }]);
    show();
    expect(await screen.findByText("GOPRO 2 loses detail in strong blue light around 4:52.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(playhead.get()).toBe(292);
  });

  it("a file gone from the project says so", async () => {
    view = settings({ files: [{ ...file, missing: true }] as never, look: { name: "file", file: "f1", strength: 80 } });
    show();
    expect(await screen.findByText("Its copy is gone from the project. Add it again.")).toBeInTheDocument();
  });

  it("couldn't be loaded: says so, with a way to ask again", async () => {
    const get = vi.spyOn(colourApi, "get").mockRejectedValue(new Error("no"));
    show();
    expect(await screen.findByText("Couldn't load the color.")).toBeInTheDocument();
    const n = get.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(n));
  });
});

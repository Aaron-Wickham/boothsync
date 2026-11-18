import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSettings, EngineEvent, Shot, ShotEffect } from "../api/types";
import { FX } from "../lib/fxFixture";
import { TIMELINE_SHORTCUTS } from "../lib/shortcuts";
import { analysisData, drop, part, ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

let emit: (e: EngineEvent) => void = () => {};
const a = vi.mocked(api);
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number) => ({ ...sync("ok", 0.97), offset_s });
const set012 = () =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 1500 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 1500 })], "c2"), role: "dj_face" },
    ],
    sync: { r1: placed(100), r2: placed(50) },
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const ev = (kind: ShotEffect["kind"], start: number, over: Partial<ShotEffect> = {}): ShotEffect => ({
  kind, start, end: start + 2, amount: 0.5, scale_from: null, scale_to: null, decay_s: 2, ...over,
});
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/** two drops, at 410 and 1000 (the 2nd one only has a shot, not a drop part, in the fixture) */
const BASE: Shot[] = [shot(100, 410, "c1"), shot(410, 700, "c2", { cut: "drop" }), shot(700, 1000, "c1"), shot(1000, 1300, "c2", { cut: "drop" })];
const withFx = (shots: Shot[], kind: ShotEffect["kind"], at: number[]): Shot[] => shots.map((s) => (at.includes(s.start) ? { ...s, effects: [...s.effects, ev(kind, s.start)] } : s));

const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const FLASH_OFF: EffectSettings = { ...FX, flash: { on: false, intensity: 50 } };
const mkView = (shots: Shot[] = BASE, effects: EffectSettings = FLASH_OFF, over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(shots), settings, effects, footage: {}, blocked_reason: null, warning: null, ...over,
});
const FLASH_ON: EffectSettings = FX;

/** Motion: the Effects section lives on the Motion step's panel, "Effects here" in its part inspector (Phase 4a). */
function renderScreen(path = "/p/p1/motion") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  seeStepTours(); // the Cuts, Motion and Clips tours hold the keys while open; their tests are in TimelineScreen.test
  resetFxPreview();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue(mkView());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const effects = async () => within(await screen.findByTestId("effects"));
const sw = async (name: string) => (await effects()).getByRole("switch", { name });
const marks = (kind: string) => document.querySelectorAll(`.fx-band .fx-mark.${kind}`).length;
const motionEv = (start: number, end: number, dir: "in" | "out" = "in"): ShotEffect =>
  ev("motion", start, { end, decay_s: null, ...(dir === "in" ? { scale_from: 1, scale_to: 1.06 } : { scale_from: 1.06, scale_to: 1 }) });
/** every shot carries a Motion event, alternating in and out, as the engine places them */
const withMotion = (shots: Shot[]): Shot[] => shots.map((s, i) => (s.camera_id ? { ...s, effects: [motionEv(s.start, s.end, i % 2 === 0 ? "in" : "out"), ...s.effects] } : s));
const shotBoxes = async () => {
  const lane = await screen.findByRole("group", { name: "Edit" });
  return within(lane)
    .getAllByRole("button", { name: /^Shot / })
    .map((b) => `${(b as HTMLElement).style.left}/${(b as HTMLElement).style.width}`);
};
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key/, ""), ...init });
const selectPart = async (kind: RegExp) => {
  await screen.findByRole("group", { name: "Edit" });
  fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: kind }));
  return within(await screen.findByRole("region", { name: "Song map details" }));
};

describe("Effects section", () => {
  it("lists two effects, Motion on every shot then Flash on drops, with no place counts", async () => {
    a.getEdit.mockResolvedValue(mkView(withFx(withMotion(BASE), "flash", [410, 1000]), FX));
    renderScreen();
    const e = await effects();
    expect(e.getAllByRole("switch").map((s) => s.textContent)).toEqual(["Show in preview", "Motion", "Flash"]);
    expect(e.getAllByRole("listitem").filter((li) => li.classList.contains("fx-row"))).toHaveLength(2);
    expect(e.getByText("Every shot")).toBeInTheDocument();
    expect(e.getByText("On drops")).toBeInTheDocument();
    expect(e.getByText("Bigger on drops, gentler in calm parts.")).toBeInTheDocument();
    expect(await sw("Motion")).toHaveAttribute("aria-checked", "true");
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "true");
    expect(e.getByRole("slider", { name: "Flash strength" })).toBeEnabled();
  });

  it("an off effect keeps its place line and disables its slider", async () => {
    renderScreen();
    const e = await effects();
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "false");
    expect(e.getByText("On drops")).toBeInTheDocument();
    expect(e.getByRole("slider", { name: "Flash strength" })).toBeDisabled();
  });

  it("switching Flash on adds flash marks at every drop, and the lane's shots do not move", async () => {
    const before = withMotion(BASE);
    a.getEdit.mockResolvedValue(mkView(before));
    a.patchEffects.mockResolvedValue(mkView(withFx(before, "flash", [410, 1000]), FLASH_ON));
    renderScreen();
    const boxes = await shotBoxes();
    expect(marks("flash")).toBe(0);
    fireEvent.click(await sw("Flash"));
    await waitFor(() => expect(marks("flash")).toBe(2));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { flash: { on: true, intensity: 50 } });
    expect(a.generateEdit).not.toHaveBeenCalled();
    expect(a.patchShots).not.toHaveBeenCalled();
    expect(await shotBoxes()).toEqual(boxes);
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Flash on.");
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "true");
  });

  it("switching Motion off leaves the Flash marks, and Flash off leaves Motion", async () => {
    const both = withFx(withMotion(BASE), "flash", [410, 1000]);
    a.getEdit.mockResolvedValue(mkView(both, FX));
    a.patchEffects.mockResolvedValue(mkView(withFx(BASE, "flash", [410, 1000]), { ...FX, motion: { on: false, intensity: 50 } }));
    renderScreen();
    await shotBoxes();
    expect(marks("flash")).toBe(2);
    fireEvent.click(await sw("Motion"));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: false, intensity: 50 } }));
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Motion off."));
    expect(marks("flash")).toBe(2);
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "true");
    expect(await sw("Motion")).toHaveAttribute("aria-checked", "false");
  });

  it("a slider commits on release, not while dragging, and rounds to 5", async () => {
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const s = (await effects()).getByRole("slider", { name: "Motion strength" });
    fireEvent.pointerDown(s);
    fireEvent.change(s, { target: { value: "72" } });
    fireEvent.change(s, { target: { value: "70" } });
    expect(a.patchEffects).not.toHaveBeenCalled();
    fireEvent.pointerUp(window);
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: true, intensity: 70 } });
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Motion strength 70."));
  });

  it("an arrow-key change commits 400 ms after the last key", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FLASH_ON));
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const s = (await effects()).getByRole("slider", { name: "Flash strength" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(s, { target: { value: "55" } });
    act(() => void vi.advanceTimersByTime(300));
    expect(a.patchEffects).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(150));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { flash: { on: true, intensity: 55 } });
  });

  it("undo puts the previous effects back", async () => {
    a.getEdit.mockResolvedValue(mkView());
    a.patchEffects.mockResolvedValueOnce(mkView(BASE, FLASH_ON)).mockResolvedValueOnce(mkView());
    renderScreen();
    fireEvent.click(await sw("Flash"));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Flash" })).toHaveAttribute("aria-checked", "true"));
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects.mock.calls[1][1]).toMatchObject({ flash: { on: false, intensity: 50 } });
    await waitFor(() => expect(screen.getByRole("switch", { name: "Flash" })).toHaveAttribute("aria-checked", "false"));
  });

  it("a failed save puts the control back and says what to do", async () => {
    a.patchEffects.mockRejectedValue(new ApiError(0, "network", "down"));
    renderScreen();
    fireEvent.click(await sw("Flash"));
    await waitFor(() => expect(within(screen.getByTestId("fx-save")).getByText(/Not saved/)).toBeInTheDocument());
    expect(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "false");
  });

  it("without an edit the rows are drawn but disabled, with the reason in text", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "none", edit: null }));
    renderScreen();
    const e = await effects();
    const reason = e.getByText("Generate an edit to use effects.");
    for (const n of ["Motion", "Flash"]) {
      const s = e.getByRole("switch", { name: n });
      expect(s).toBeDisabled();
      expect(s.getAttribute("aria-describedby")).toBe(reason.id);
    }
    expect(e.getByRole("slider", { name: "Motion strength" })).toBeDisabled();
    expect(e.getByRole("switch", { name: "Show in preview" })).toBeEnabled();
  });

  it("notes: no drops in the song map, and a stale edit", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [], parts: [part("p1", "calm", 10, 1990)] }));
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "stale" }));
    renderScreen();
    const e = await effects();
    expect(e.getByText("No drops in the song map yet, so Flash has nowhere to go. Mark a drop with D.")).toBeInTheDocument();
    expect(e.getByText("Effects already follow the song map. Cuts update when you click Update edit.")).toBeInTheDocument();
    expect(e.getByRole("switch", { name: "Motion" })).toBeEnabled();
  });

  it("the engine being away disables the rows with its reason", async () => {
    renderScreen();
    await effects();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    const s = await sw("Flash");
    await waitFor(() => expect(s).toBeDisabled());
    expect(screen.getAllByText("Reconnecting to the engine…").length).toBeGreaterThan(0);
    expect(s.getAttribute("aria-describedby")).toBeTruthy();
  });
});

describe("Use these settings for new projects", () => {
  it("saves, then reads Saved for new projects.", async () => {
    a.saveDefaultsFromProject.mockResolvedValue({ energy: 1, effects: FX } as never);
    renderScreen();
    const e = await effects();
    expect(e.getByText("Saves Energy and effects. The camera mix stays with this project.")).toBeInTheDocument();
    fireEvent.click(e.getByRole("button", { name: "Use these settings for new projects" }));
    await waitFor(() => expect(e.getByText("Saved for new projects.")).toBeInTheDocument());
    expect(a.saveDefaultsFromProject).toHaveBeenCalledWith("p1");
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Saved for new projects.");
  });

  it("the Edit actions menu item turns off when the engine goes away", async () => {
    renderScreen();
    await effects();
    const panel = screen.getByTestId("effects").closest(".edit-panel") as HTMLElement;
    const item = () => {
      fireEvent.click(within(panel).getByRole("button", { name: "Edit actions" }));
      const it = within(panel).getByRole("menuitem", { name: /Use these settings for new projects/ });
      return it;
    };
    expect(item()).toBeEnabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    await waitFor(() => expect(screen.getAllByText("Reconnecting to the engine…").length).toBeGreaterThan(0));
    expect(item()).toBeDisabled();
  });

  it("a failure says Not saved with Retry, which tries again", async () => {
    a.saveDefaultsFromProject.mockRejectedValueOnce(new ApiError(0, "network", "down")).mockResolvedValueOnce({ energy: 1, effects: FX } as never);
    renderScreen();
    const e = await effects();
    fireEvent.click(e.getByRole("button", { name: "Use these settings for new projects" }));
    const retry = await waitFor(() => e.getAllByRole("button", { name: "Try again" }).find((b) => b.closest(".save-state.danger-text"))!);
    fireEvent.click(retry);
    await waitFor(() => expect(e.getByText("Saved for new projects.")).toBeInTheDocument());
  });
});

describe("Part inspector: Effects here", () => {
  const MF = { motion: FX.motion, flash: FX.flash };
  it("a drop part is Project by default with one summary line, and Custom seeds Motion and Flash from the project", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FLASH_ON));
    a.patchEffects.mockResolvedValue(mkView(BASE, { ...FLASH_ON, parts: [{ t: 410, effects: MF }] }));
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("Effects here")).toBeInTheDocument();
    expect(side.getByRole("radio", { name: "Project" })).toBeChecked();
    expect(side.getByText("Motion 50 · Flash 50")).toBeInTheDocument();
    fireEvent.click(within(side.getByRole("radiogroup", { name: "Effects here" })).getByRole("radio", { name: "Custom" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [{ t: 410, effects: { motion: { on: true, intensity: 50 }, flash: { on: true, intensity: 50 } } }] });
    const rows = await screen.findByTestId("part-fx");
    expect(within(rows).getByRole("switch", { name: "Flash" })).toHaveAttribute("aria-checked", "true");
    expect(within(rows).getByRole("switch", { name: "Motion" })).toHaveAttribute("aria-checked", "true");
    expect(within(rows).getAllByRole("switch")).toHaveLength(2);
  });

  it("the part's Custom Flash off removes only that drop's flash: the project's Flash stays on", async () => {
    const withBoth = withFx(withMotion(BASE), "flash", [410, 1000]);
    const custom: EffectSettings = { ...FLASH_ON, parts: [{ t: 410, effects: MF }] };
    a.getEdit.mockResolvedValue(mkView(withBoth, custom));
    const off = { ...custom, parts: [{ t: 410, effects: { motion: FX.motion, flash: { on: false, intensity: 50 } } }] };
    a.patchEffects.mockResolvedValue(mkView(withFx(withMotion(BASE), "flash", [1000]), off));
    renderScreen();
    await selectPart(/^Drop, Song 1/);
    expect(marks("flash")).toBe(2);
    const rows = within(await screen.findByTestId("part-fx"));
    fireEvent.click(rows.getByRole("switch", { name: "Flash" }));
    await waitFor(() => expect(marks("flash")).toBe(1));
    const sent = a.patchEffects.mock.calls[0][1];
    expect(Object.keys(sent)).toEqual(["parts"]); // the project's Flash is not touched
    expect(sent.parts).toEqual(off.parts);
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "true");
  });

  it("back to Project drops the override", async () => {
    const custom: EffectSettings = { ...FX, parts: [{ t: 410, effects: MF }] };
    a.getEdit.mockResolvedValue(mkView(BASE, custom));
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    fireEvent.click(side.getByRole("radio", { name: "Project" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [] }));
  });

  it("lives on Motion: on Cuts the part's Cut every is in the Cuts panel, no Effects here, and the panel has no Effects section", async () => {
    renderScreen("/p/p1/cuts");
    const side = await selectPart(/^Calm, Song 1/);
    expect(side.queryByText("Effects here")).toBeNull();
    expect(screen.queryByTestId("effects")).toBeNull();
    const cuts = within(screen.getByRole("region", { name: "Edit controls" }));
    expect(cuts.getByRole("radiogroup", { name: "Cut every" })).toBeInTheDocument();
    expect(cuts.getByRole("button", { name: "Re-roll this section" })).toBeInTheDocument();
  });

  it("on Motion the part has Effects here and no Cut every", async () => {
    renderScreen();
    const side = await selectPart(/^Calm, Song 1/);
    expect(side.getByText("Effects here")).toBeInTheDocument();
    expect(side.queryByRole("radiogroup", { name: "Cut every" })).toBeNull();
  });

  it("a calm part shows Motion only", async () => {
    a.getAnalysis.mockResolvedValue(ready({ ...analysisData(), parts: [part("p1", "calm", 10, 400), part("p2", "drop", 410, 900)], drops: [drop(410, { id: "d1" })] }));
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const side = await selectPart(/^Calm, Song 1/);
    expect(side.getByText("Effects here")).toBeInTheDocument();
    expect(side.getByText("Motion 50")).toBeInTheDocument();
    fireEvent.click(within(side.getByRole("radiogroup", { name: "Effects here" })).getByRole("radio", { name: "Custom" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [{ t: 10, effects: { motion: { on: true, intensity: 50 } } }] }));
  });

  it("a build and a Groove part show Motion only, with no reason about drops", async () => {
    renderScreen();
    let side = await selectPart(/^Build, Song 1/);
    expect(side.getByText("Motion 50")).toBeInTheDocument();
    expect(side.queryByText(/Flash/)).toBeNull();
    expect(side.queryByText(/lead into a drop/)).toBeNull();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Groove, Song 1/ }));
    side = within(await screen.findByRole("region", { name: "Song map details" }));
    await waitFor(() => expect(side.getByText("Effects here")).toBeInTheDocument());
    expect(side.getByText("Motion 50")).toBeInTheDocument();
  });

  it("an untimed drop keeps Motion and says why it has no Flash, and how to get it", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "calm", 10, 800), part("p2", "drop", 810, 900)], drops: [drop(810, { timed: false, id: "d1" })] }),
    );
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No Flash here: the drop's time isn't sure. Confirm it with Drop time is right to add it.")).toBeInTheDocument();
    expect(side.getByText("Motion 50")).toBeInTheDocument();
    expect(side.getByRole("radiogroup", { name: "Effects here" })).toBeInTheDocument();
  });

  it("changing Motion on a drop that is now untimed keeps the override's saved Flash", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "calm", 10, 800), part("p2", "drop", 810, 900)], drops: [drop(810, { timed: false, id: "d1" })] }),
    );
    const saved = { motion: { on: true, intensity: 50 }, flash: { on: false, intensity: 70 } };
    a.getEdit.mockResolvedValue(mkView(BASE, { ...FX, parts: [{ t: 810, effects: saved }] }));
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    await selectPart(/^Drop, Song 1/);
    const rows = within(await screen.findByTestId("part-fx"));
    expect(rows.queryByRole("switch", { name: "Flash" })).toBeNull();
    fireEvent.click(rows.getByRole("switch", { name: "Motion" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects.mock.calls[0][1]).toEqual({ parts: [{ t: 810, effects: { motion: { on: false, intensity: 50 }, flash: saved.flash } }] });
  });

  it("a confirmed untimed drop loses the second sentence", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "calm", 10, 800), part("p2", "drop", 810, 900)], drops: [drop(810, { timed: false, id: "d1", confirmed: true })] }),
    );
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No Flash here: the drop's time isn't sure.")).toBeInTheDocument();
  });

  it("a drop off the downbeat gets its own line, and the build before it has none", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "build", 300, 410), part("p2", "drop", 410, 600)], drops: [drop(410, { off_downbeat: true, timed: false, id: "d1" })] }),
    );
    renderScreen();
    let side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No Flash here: the drop isn't on a downbeat.")).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1/ }));
    side = within(await screen.findByRole("region", { name: "Song map details" }));
    await waitFor(() => expect(side.getByText("Motion 50")).toBeInTheDocument());
    expect(side.queryByText(/No Flash here/)).toBeNull();
  });

  it("with no edit yet it says to generate one", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "none", edit: null }));
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("Generate an edit to use effects.")).toBeInTheDocument();
  });
});

describe("Shot inspector: the effects line", () => {
  const selectShot = async () => {
    const lane = await screen.findByRole("group", { name: "Edit" });
    fireEvent.pointerDown(lane, { clientX: 250, pointerId: 1 }); // 500 s: the 410–700 shot
    fireEvent.pointerUp(window, { clientX: 250, pointerId: 1 });
    return screen.findByRole("region", { name: "Shot details" });
  };
  const withMany = (dir: "in" | "out" = "in") => BASE.map((s) => (s.start === 410 ? { ...s, effects: [ev("flash", 410), motionEv(410, 700, dir)] } : s));

  it("names Motion with its direction, then Flash", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen();
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Effects: Motion (zoom in), Flash");
    expect(within(side).getByTestId("shot-effects")).not.toHaveTextContent("off in preview");
  });

  it("says off in preview when the preview switch is off", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen();
    await selectShot();
    key("KeyE", { key: "E", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("shot-effects")).toHaveTextContent("Effects: Motion (zoom in), Flash · off in preview"));
  });

  it("says zoom out for an out shot", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany("out")));
    renderScreen();
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Effects: Motion (zoom out), Flash");
  });

  it("None for a shot without effects", async () => {
    renderScreen();
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Effects: None");
  });
});

describe("EDIT lane marks", () => {
  it("draws Flash ticks only: every shot has Motion, so Motion gets no mark", async () => {
    const shots = withFx(withMotion(BASE), "flash", [410]);
    a.getEdit.mockResolvedValue(mkView(shots));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(marks("flash")).toBe(1);
    expect(document.querySelectorAll(".fx-band .fx-mark")).toHaveLength(1);
    expect(document.querySelector(".fx-band")).toHaveAttribute("aria-hidden", "true");
  });

  it("with Motion alone the band is empty", async () => {
    a.getEdit.mockResolvedValue(mkView(withMotion(BASE)));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(document.querySelectorAll(".fx-band .fx-mark")).toHaveLength(0);
  });

  it("the shot names carry the effects in words, since the marks are decorative", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE.map((s) => (s.start === 410 ? { ...s, effects: [motionEv(410, 700, "out"), ev("flash", 410)] } : s))));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(screen.getByRole("button", { name: /^Shot 2,.*effects: motion \(zoom out\), flash/ })).toBeInTheDocument();
  });
});

describe("Effects in preview", () => {
  it("the switch is on by default, ⇧E flips it and says so, and the help line names the reason", async () => {
    renderScreen();
    const s = await sw("Show in preview");
    expect(s).toHaveAttribute("aria-checked", "true");
    key("KeyE", { key: "E", shiftKey: true });
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "false"));
    expect(screen.getByText("Effects are in the edit but not shown here.")).toBeInTheDocument();
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Effects in preview off.");
    fireEvent.click(s);
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Effects in preview on.");
  });

  it("is not a project change: nothing is sent, and it is not in the undo history", async () => {
    renderScreen();
    fireEvent.click(await sw("Show in preview"));
    expect(a.patchEffects).not.toHaveBeenCalled();
    key("KeyZ", { key: "z", metaKey: true });
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("⇧E is on the keys sheet", () => {
    expect(TIMELINE_SHORTCUTS).toContainEqual({ keys: "⇧E", action: "Effects in preview on or off" });
  });
});

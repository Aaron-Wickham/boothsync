import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSettings, EngineEvent, Shot, ShotEffect } from "../api/types";
import { FX } from "../lib/fxFixture";
import { TIMELINE_SHORTCUTS } from "../lib/shortcuts";
import { analysisData, drop, part, ready } from "../test/analysisFixtures";
import { cam, media, project, rec, sync } from "../test/fixtures";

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

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [] };
const ev = (kind: ShotEffect["kind"], start: number, over: Partial<ShotEffect> = {}): ShotEffect => ({
  kind, start, end: start + 2, amount: 0.5, ramp: null, slice_s: null, decay_s: 2, ...over,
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
const mkView = (shots: Shot[] = BASE, effects: EffectSettings = FX, over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(shots), settings, effects, footage: {}, blocked_reason: null, warning: null, ...over,
});
const FLASH_ON: EffectSettings = { ...FX, flash: { on: true, intensity: 50 } };

function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/timeline"]}>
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
  it("lists the five effects in the order of the music, each with where it lands and how many places it has", async () => {
    a.getEdit.mockResolvedValue(mkView(withFx(withFx(BASE, "punch_in", [410, 1000]), "push_in", [100])));
    renderScreen();
    const e = await effects();
    expect(e.getAllByRole("switch").map((s) => s.textContent)).toEqual(["Show in preview", "Push-in", "Stutter", "Punch-in", "Flash", "Beat pulse"]);
    expect(e.getByText("Through builds · 1")).toBeInTheDocument();
    expect(e.getByText("On drops · 2")).toBeInTheDocument(); // Punch-in: on, 2 events
    expect(e.getByText("Before drops")).toBeInTheDocument(); // off: no count
    expect(e.getAllByText("On drops")).toHaveLength(1); // Flash (off)
    expect(await sw("Push-in")).toHaveAttribute("aria-checked", "true");
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "false");
    expect(e.getByRole("slider", { name: "Flash strength" })).toBeDisabled();
  });

  it("switching Flash on adds flash marks at every effect drop, and the lane's shots do not move", async () => {
    const before = withFx(BASE, "punch_in", [410, 1000]);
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

  it("a slider commits on release, not while dragging, and rounds to 5", async () => {
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const s = (await effects()).getByRole("slider", { name: "Punch-in strength" });
    fireEvent.pointerDown(s);
    fireEvent.change(s, { target: { value: "72" } });
    fireEvent.change(s, { target: { value: "70" } });
    expect(a.patchEffects).not.toHaveBeenCalled();
    fireEvent.pointerUp(window);
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { punch_in: { on: true, intensity: 70 } });
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Punch-in strength 70."));
  });

  it("an arrow-key change commits 400 ms after the last key", async () => {
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const s = (await effects()).getByRole("slider", { name: "Push-in strength" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(s, { target: { value: "55" } });
    act(() => void vi.advanceTimersByTime(300));
    expect(a.patchEffects).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(150));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { push_in: { on: true, intensity: 55 } });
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
    expect(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(await sw("Flash")).toHaveAttribute("aria-checked", "false");
  });

  it("without an edit the rows are drawn but disabled, with the reason in text", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "none", edit: null }));
    renderScreen();
    const e = await effects();
    const reason = e.getByText("Generate an edit to use effects.");
    for (const n of ["Push-in", "Stutter", "Punch-in", "Flash", "Beat pulse"]) {
      const s = e.getByRole("switch", { name: n });
      expect(s).toBeDisabled();
      expect(s.getAttribute("aria-describedby")).toBe(reason.id);
    }
    expect(e.getByRole("slider", { name: "Punch-in strength" })).toBeDisabled();
    expect(e.getByRole("switch", { name: "Show in preview" })).toBeEnabled();
  });

  it("notes: no drops in the song map, and a stale edit", async () => {
    a.getAnalysis.mockResolvedValue(ready({ drops: [], parts: [part("p1", "calm", 10, 1990)] }));
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "stale" }));
    renderScreen();
    const e = await effects();
    expect(e.getByText("No drops in the song map yet, so there's nowhere to put effects. Mark a drop with D.")).toBeInTheDocument();
    expect(e.getByText("Effects already follow the song map. Cuts update when you click Update edit.")).toBeInTheDocument();
    expect(e.getByRole("switch", { name: "Punch-in" })).toBeEnabled();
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
    const retry = await waitFor(() => e.getAllByRole("button", { name: "Retry" }).find((b) => b.closest(".save-state.danger-text"))!);
    fireEvent.click(retry);
    await waitFor(() => expect(e.getByText("Saved for new projects.")).toBeInTheDocument());
  });
});

describe("Part inspector: Effects here", () => {
  it("a drop part is Project by default with one summary line, and Custom seeds its rows from the project", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FLASH_ON));
    a.patchEffects.mockResolvedValue(mkView(BASE, { ...FLASH_ON, parts: [{ t: 410, effects: { punch_in: FLASH_ON.punch_in, flash: FLASH_ON.flash, pulse: FLASH_ON.pulse } }] }));
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("Effects here")).toBeInTheDocument();
    expect(side.getByRole("radio", { name: "Project" })).toBeChecked();
    expect(side.getByText("Punch-in 50 · Flash 50 · Beat pulse off")).toBeInTheDocument();
    fireEvent.click(within(side.getByRole("radiogroup", { name: "Effects here" })).getByRole("radio", { name: "Custom" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [{ t: 410, effects: { punch_in: { on: true, intensity: 50 }, flash: { on: true, intensity: 50 }, pulse: { on: false, intensity: 50 } } }] });
    const rows = await screen.findByTestId("part-fx");
    expect(within(rows).getByRole("switch", { name: "Flash" })).toHaveAttribute("aria-checked", "true");
    expect(within(rows).queryByRole("switch", { name: "Push-in" })).toBeNull();
  });

  it("the part's Custom Flash off removes only that drop's flash: the project's Flash stays on", async () => {
    const withBoth = withFx(withFx(BASE, "flash", [410, 1000]), "punch_in", [410, 1000]);
    const custom: EffectSettings = { ...FLASH_ON, parts: [{ t: 410, effects: { punch_in: FLASH_ON.punch_in, flash: FLASH_ON.flash, pulse: FLASH_ON.pulse } }] };
    a.getEdit.mockResolvedValue(mkView(withBoth, custom));
    const off = { ...custom, parts: [{ t: 410, effects: { punch_in: FLASH_ON.punch_in, flash: { on: false, intensity: 50 }, pulse: FLASH_ON.pulse } }] };
    a.patchEffects.mockResolvedValue(mkView(withFx(withFx(BASE, "flash", [1000]), "punch_in", [410, 1000]), off));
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
    expect(marks("punch")).toBe(2);
  });

  it("back to Project drops the override", async () => {
    const custom: EffectSettings = { ...FX, parts: [{ t: 410, effects: { punch_in: FX.punch_in, flash: FX.flash, pulse: FX.pulse } }] };
    a.getEdit.mockResolvedValue(mkView(BASE, custom));
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    fireEvent.click(side.getByRole("radio", { name: "Project" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [] }));
  });

  it("a build is Push-in and Stutter", async () => {
    renderScreen();
    const side = await selectPart(/^Build, Song 1/);
    expect(side.getByText("Push-in 50 · Stutter off")).toBeInTheDocument();
  });

  it("a Groove part has no Effects section", async () => {
    renderScreen();
    const side = await selectPart(/^Groove, Song 1/);
    expect(side.queryByText("Effects here")).toBeNull();
  });

  it("an untimed drop says why it has no effects, and how to get them", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "calm", 10, 800), part("p2", "drop", 810, 900)], drops: [drop(810, { timed: false, id: "d1" })] }),
    );
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No effects here: the drop's time isn't sure. Confirm it with Drop time is right to add them.")).toBeInTheDocument();
    expect(side.queryByRole("radiogroup", { name: "Effects here" })).toBeNull();
  });

  it("an untimed drop that was confirmed in time loses the second sentence only when it can't be confirmed", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "calm", 10, 800), part("p2", "drop", 810, 900)], drops: [drop(810, { timed: false, id: "d1", confirmed: true })] }),
    );
    renderScreen();
    const side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No effects here: the drop's time isn't sure.")).toBeInTheDocument();
  });

  it("a drop off the downbeat and a build with no drop each get their own line", async () => {
    a.getAnalysis.mockResolvedValue(
      ready({ ...analysisData(), parts: [part("p1", "build", 300, 410), part("p2", "drop", 410, 600)], drops: [drop(410, { off_downbeat: true, timed: false, id: "d1" })] }),
    );
    renderScreen();
    let side = await selectPart(/^Drop, Song 1/);
    expect(side.getByText("No effects here: the drop isn't on a downbeat.")).toBeInTheDocument();
    // the build leads into that same drop
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1/ }));
    side = within(await screen.findByRole("region", { name: "Song map details" }));
    await waitFor(() => expect(side.getByText("No effects here: the drop isn't on a downbeat.")).toBeInTheDocument());
  });

  it("a build that leads into no drop says so", async () => {
    a.getAnalysis.mockResolvedValue(ready({ ...analysisData(), parts: [part("p1", "calm", 10, 300), part("p2", "build", 300, 410), part("p3", "groove", 410, 900)], drops: [] }));
    renderScreen();
    const side = await selectPart(/^Build, Song 1/);
    expect(side.getByText("No effects here: this build doesn't lead into a drop.")).toBeInTheDocument();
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
  const withMany = () => BASE.map((s) => (s.start === 410 ? { ...s, effects: [ev("pulse", 410), ev("punch_in", 410)] } : s));

  it("names the effects in the fixed order, and None when there are none", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen();
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Effects: Punch-in, Beat pulse");
    expect(within(side).getByTestId("shot-effects")).not.toHaveTextContent("off in preview");
  });

  it("says off in preview when the preview switch is off", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen();
    await selectShot();
    key("KeyE", { key: "E", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("shot-effects")).toHaveTextContent("Effects: Punch-in, Beat pulse · off in preview"));
  });

  it("None for a shot without effects", async () => {
    renderScreen();
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Effects: None");
  });
});

describe("EDIT lane marks", () => {
  it("draws each effect as a shape in the band, from the edit's events, never as a camera colour", async () => {
    const shots = BASE.map((s) =>
      s.start === 100 ? { ...s, effects: [ev("push_in", 100, { end: 410, ramp: [100, 410], decay_s: null }), ev("stutter", 300, { slice_s: 0.1, end: 301 })] } : s.start === 410 ? { ...s, effects: [ev("flash", 410), ev("punch_in", 410, { decay_s: 4 })] } : s,
    );
    a.getEdit.mockResolvedValue(mkView(shots));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(marks("push")).toBe(1);
    expect(marks("stutter")).toBe(1);
    expect(marks("flash")).toBe(1);
    expect(marks("punch")).toBe(1);
    expect(document.querySelector(".fx-band")).toHaveAttribute("aria-hidden", "true");
    expect(document.querySelector<HTMLElement>(".fx-mark.punch")!.style.clipPath).toContain("polygon");
  });

  it("a push-in ramp carried by every shot of the build is drawn once", async () => {
    const ramp = ev("push_in", 100, { ramp: [100, 410], decay_s: null });
    const shots = [shot(100, 200, "c1", { effects: [{ ...ramp, end: 200 }] }), shot(200, 410, "c2", { effects: [{ ...ramp, start: 200, end: 410 }] }), shot(410, 700, "c1", { cut: "drop" })];
    a.getEdit.mockResolvedValue(mkView(shots));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(marks("push")).toBe(1);
  });

  it("the shot names carry the effects in words, since the marks are decorative", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE.map((s) => (s.start === 410 ? { ...s, effects: [ev("punch_in", 410), ev("pulse", 410)] } : s))));
    renderScreen();
    await screen.findByRole("group", { name: "Edit" });
    expect(screen.getByRole("button", { name: /^Shot 2,.*effects: punch-in, beat pulse/ })).toBeInTheDocument();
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

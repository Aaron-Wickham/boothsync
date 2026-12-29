import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSettings, EngineEvent, Shot, ShotEffect } from "../api/types";
import { FX } from "../lib/fxFixture";
import { TIMELINE_SHORTCUTS } from "../lib/shortcuts";
import { ready } from "../test/analysisFixtures";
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
  kind, start, end: start + 2, amount: 0.5, scale_from: null, scale_to: null, ...over,
});
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/** two drops, at 410 and 1000 (the 2nd one only has a shot, not a drop part, in the fixture) */
const BASE: Shot[] = [shot(100, 410, "c1"), shot(410, 700, "c2", { cut: "drop" }), shot(700, 1000, "c1"), shot(1000, 1300, "c2", { cut: "drop" })];

const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const MOTION_OFF: EffectSettings = { ...FX, motion: { on: false, intensity: 50 } };
const mkView = (shots: Shot[] = BASE, effects: EffectSettings = FX, over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(shots), settings, effects, footage: {}, blocked_reason: null, warning: null, ...over,
});

/** Motion: the Motion step's panel; its whole set level holds what the Motion section held (Phase 4c: the ladder, MotionPanel.test). */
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
    localStorage.setItem("boothsync:cuts:fine-tune", "true"); // open: these tests use the rows under it
    localStorage.setItem("boothsync:motion:fine-tune", "true");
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
/** the Motion row: Off / Low / Medium / High */
const motion = async () => within((await effects()).getByRole("radiogroup", { name: "Motion" }));
const opt = async (name: string) => (await motion()).getByRole("radio", { name });
/** Show in preview: the eye in the Motion panel's head */
const eye = async () => within(await screen.findByRole("region", { name: "Motion controls" })).getByRole("switch", { name: "Show in preview" });
const motionEv = (start: number, end: number, dir: "in" | "out" = "in"): ShotEffect =>
  ev("motion", start, { end, ...(dir === "in" ? { scale_from: 1, scale_to: 1.06 } : { scale_from: 1.06, scale_to: 1 }) });
/** every shot carries a Motion event, alternating in and out, as the engine places them */
const withMotion = (shots: Shot[]): Shot[] => shots.map((s, i) => (s.camera_id ? { ...s, effects: [motionEv(s.start, s.end, i % 2 === 0 ? "in" : "out"), ...s.effects] } : s));
const shotBoxes = async () => {
  const lane = await screen.findByRole("group", { name: "Cuts" });
  return within(lane)
    .getAllByRole("button", { name: /^Cut \d+, / })
    .map((b) => `${(b as HTMLElement).style.left}/${(b as HTMLElement).style.width}`);
};
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key/, ""), ...init });
const selectPart = async (kind: RegExp) => {
  await screen.findByRole("group", { name: "Cuts" });
  fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: kind }));
  return within(await screen.findByRole("region", { name: "Song map details" }));
};

describe("Motion section", () => {
  it("the whole set shows Motion as presets and the zoom line; Show in preview is the eye in the head", async () => {
    a.getEdit.mockResolvedValue(mkView(withMotion(BASE)));
    renderScreen();
    const e = await effects();
    expect((await motion()).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Low", "Medium", "High"]);
    expect(await opt("Medium")).toBeChecked();
    expect(e.getAllByTestId("fx-motion")).toHaveLength(1);
    expect(e.getByTitle("In and out · up to 6% per 8 beats on drops")).toBeInTheDocument();
    expect(e.queryByRole("slider")).toBeNull();
    expect(e.queryByRole("switch", { name: "Motion" })).toBeNull(); // Motion is presets; the switches are the Style group's
    expect(await eye()).toHaveAttribute("aria-checked", "true");
  });

  it("an off Motion checks Off and says so", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, MOTION_OFF));
    renderScreen();
    const e = await effects();
    expect(await opt("Off")).toBeChecked();
    expect(e.getByText("Motion off")).toBeInTheDocument();
  });

  it("Off sends only that change (the strength kept), and the lane's shots do not move", async () => {
    const before = withMotion(BASE);
    a.getEdit.mockResolvedValue(mkView(before));
    a.patchEffects.mockResolvedValue(mkView(BASE, MOTION_OFF));
    renderScreen();
    const boxes = await shotBoxes();
    fireEvent.click(await opt("Off"));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: false, intensity: 50 } }));
    expect(a.generateEdit).not.toHaveBeenCalled();
    expect(a.patchShots).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Motion off."));
    expect(await shotBoxes()).toEqual(boxes);
    await waitFor(async () => expect(await opt("Off")).toBeChecked());
  });

  it("a preset commits on click, once", async () => {
    a.patchEffects.mockResolvedValue(mkView(BASE, { ...FX, motion: { on: true, intensity: 75 } }));
    renderScreen();
    fireEvent.click(await opt("High"));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: true, intensity: 75 } });
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Motion: High."));
  });

  it("an arrow key on the row picks the next preset at once", async () => {
    a.patchEffects.mockResolvedValue(mkView());
    renderScreen();
    fireEvent.keyDown(await opt("Medium"), { key: "ArrowLeft" });
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: true, intensity: 25 } }));
  });

  it("a strength that is no preset shows as its own option", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, { ...FX, motion: { on: true, intensity: 40 } }));
    renderScreen();
    expect((await motion()).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Low", "Custom", "Medium", "High"]);
    expect(await opt("Custom")).toBeChecked();
  });

  it("undo puts the previous Motion setting back", async () => {
    a.getEdit.mockResolvedValue(mkView());
    a.patchEffects.mockResolvedValueOnce(mkView(BASE, MOTION_OFF)).mockResolvedValueOnce(mkView());
    renderScreen();
    fireEvent.click(await opt("Off"));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await opt("Off")).toBeChecked());
    key("KeyZ", { key: "z", metaKey: true });
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects.mock.calls[1][1]).toMatchObject({ motion: { on: true, intensity: 50 } });
    await waitFor(async () => expect(await opt("Medium")).toBeChecked());
  });

  it("a failed save puts the control back and says what to do", async () => {
    a.patchEffects.mockRejectedValue(new ApiError(0, "network", "down"));
    renderScreen();
    fireEvent.click(await opt("Off"));
    await waitFor(() => expect(within(screen.getByTestId("fx-save")).getByText(/Not saved/)).toBeInTheDocument());
    expect(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(await opt("Medium")).toBeChecked();
  });

  it("without an edit the row is drawn but disabled, with the reason in text", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "none", edit: null }));
    renderScreen();
    const e = await effects();
    const reason = e.getByText("Make cuts to use Motion.");
    const row = e.getByRole("radiogroup", { name: "Motion" });
    for (const r of within(row).getAllByRole("radio")) expect(r).toBeDisabled();
    expect(row.getAttribute("aria-describedby")).toBe(reason.id);
    expect(await eye()).toBeEnabled();
  });

  it("a stale edit says Motion already follows the song map", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE, FX, { status: "stale" }));
    renderScreen();
    const e = await effects();
    expect(e.getByText("Motion already follows the song map. Cuts update when you click Update cuts.")).toBeInTheDocument();
    expect(await opt("High")).toBeEnabled();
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
    await waitFor(async () => expect(await opt("High")).toBeDisabled());
    expect(screen.getAllByText("Reconnecting…").length).toBeGreaterThan(0);
    expect((await effects()).getByRole("radiogroup", { name: "Motion" }).getAttribute("aria-describedby")).toBeTruthy();
  });
});

describe("Use these settings for new projects", () => {
  const menuItem = async () => {
    await effects();
    const panel = screen.getByTestId("effects").closest(".edit-panel") as HTMLElement;
    fireEvent.click(within(panel).getByRole("button", { name: "Panel actions" }));
    return within(panel).getByRole("menuitem", { name: /Use these settings for new projects/ });
  };

  it("is in Motion's ⋯ menu, which holds no Cuts actions; it saves and says Saved for new projects.", async () => {
    a.saveDefaultsFromProject.mockResolvedValue({ energy: 1, effects: FX } as never);
    renderScreen();
    expect((await effects()).queryByRole("button", { name: "Use these settings for new projects" })).toBeNull();
    const item = await menuItem();
    // the Motion panel's menu: re-cutting, unlocking and the camera mix belong to Cuts
    for (const cutsOnly of ["Re-cut all", "Unlock all cuts…", "Reset camera mix"]) expect(screen.queryByRole("menuitem", { name: cutsOnly })).toBeNull();
    fireEvent.click(item);
    await waitFor(() => expect(a.saveDefaultsFromProject).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Saved for new projects."));
  });

  it("the Edit actions menu item turns off when the engine goes away", async () => {
    renderScreen();
    await effects();
    const panel = screen.getByTestId("effects").closest(".edit-panel") as HTMLElement;
    const item = () => {
      fireEvent.click(within(panel).getByRole("button", { name: "Panel actions" }));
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
    await waitFor(() => expect(screen.getAllByText("Reconnecting…").length).toBeGreaterThan(0));
    expect(item()).toBeDisabled();
  });

  it("a failure says Not saved in the panel with Try again, which tries again", async () => {
    a.saveDefaultsFromProject.mockRejectedValueOnce(new ApiError(0, "network", "down")).mockResolvedValueOnce({ energy: 1, effects: FX } as never);
    renderScreen();
    fireEvent.click(await menuItem());
    const e = await effects();
    await waitFor(() => expect(e.getByText(/Not saved for new projects/)).toBeInTheDocument());
    fireEvent.click(within(e.getByText(/Not saved for new projects/)).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.saveDefaultsFromProject).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(e.queryByText(/Not saved for new projects/)).toBeNull());
  });
});

describe("Part inspector: no Motion of its own (Motion is set on the Motion step's panel)", () => {
  it("on Cuts the part's Cut every is in the Cuts panel, and the panel has no Motion", async () => {
    renderScreen("/p/p1/cuts");
    const side = await selectPart(/^Intro, Song 1/);
    expect(side.queryByRole("radiogroup", { name: "Motion" })).toBeNull();
    expect(screen.queryByTestId("effects")).toBeNull();
    const cuts = within(screen.getByRole("region", { name: "Edit controls" }));
    expect(cuts.getByRole("radiogroup", { name: "Cut every" })).toBeInTheDocument();
    expect(cuts.getByRole("button", { name: "Re-cut this section" })).toBeInTheDocument();
  });

  it("on Motion the part has neither Motion nor Cut every: the section is a level of the panel", async () => {
    renderScreen();
    const side = await selectPart(/^Intro, Song 1/);
    expect(side.queryByRole("radiogroup", { name: "Motion" })).toBeNull();
    expect(side.queryByRole("radiogroup", { name: "Cut every" })).toBeNull();
    const p = within(screen.getByRole("region", { name: "Motion controls" }));
    expect(within(p.getByRole("navigation", { name: "Editing level" })).getByRole("button", { current: true })).toHaveTextContent("Intro 1 · Song 1");
  });
});

// on Cuts and Motion a cut is a level of the panel; the shot inspector shows on the other steps (Export here)
describe("Shot inspector: the effects line", () => {
  const selectShot = async () => {
    const lane = await screen.findByRole("group", { name: "Cuts" });
    fireEvent.pointerDown(lane, { clientX: 250, pointerId: 1 }); // 500 s: the 410–700 shot
    fireEvent.pointerUp(window, { clientX: 250, pointerId: 1 });
    return screen.findByRole("region", { name: "Cut details" });
  };
  it("has a Close button, which lets the cut go", async () => {
    renderScreen("/p/p1/export");
    fireEvent.click(within(await selectShot()).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Cut details" })).toBeNull());
  });

  const withMany = (dir: "in" | "out" = "in") => BASE.map((s) => (s.start === 410 ? { ...s, effects: [motionEv(410, 700, dir)] } : s));

  it("names Motion with its direction", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen("/p/p1/export");
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Motion (zoom in)");
    expect(within(side).getByTestId("shot-effects")).not.toHaveTextContent("off in preview");
  });

  it("says off in preview when the preview switch is off", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany()));
    renderScreen("/p/p1/export");
    await selectShot();
    key("KeyE", { key: "E", shiftKey: true });
    await waitFor(() => expect(screen.getByTestId("shot-effects")).toHaveTextContent("Motion (zoom in) · off in preview"));
  });

  it("says zoom out for an out shot", async () => {
    a.getEdit.mockResolvedValue(mkView(withMany("out")));
    renderScreen("/p/p1/export");
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("Motion (zoom out)");
  });

  it("None for a shot without effects", async () => {
    renderScreen("/p/p1/export");
    const side = await selectShot();
    expect(within(side).getByTestId("shot-effects")).toHaveTextContent("None");
  });
});

describe("EDIT lane: shot names", () => {
  it("the shot names carry Motion in words", async () => {
    a.getEdit.mockResolvedValue(mkView(BASE.map((s) => (s.start === 410 ? { ...s, effects: [motionEv(410, 700, "out")] } : s))));
    renderScreen();
    await screen.findByRole("group", { name: "Cuts" });
    expect(screen.getByRole("button", { name: /^Cut 2,.*effects: motion \(zoom out\)/ })).toBeInTheDocument();
  });
});

describe("Effects in preview", () => {
  it("the eye is on by default, ⇧E flips it and says so", async () => {
    renderScreen();
    const s = await eye();
    expect(s).toHaveAttribute("aria-checked", "true");
    key("KeyE", { key: "E", shiftKey: true });
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "false"));
    // off by choice: no line under the switch (only a reduced-motion Mac gets one)
    expect(screen.queryByText(/set to reduce motion/)).toBeNull();
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Effects in preview off.");
    fireEvent.click(s);
    await waitFor(() => expect(s).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Effects in preview on.");
  });

  it("is not a project change: nothing is sent, and it is not in the undo history", async () => {
    renderScreen();
    fireEvent.click(await eye());
    expect(a.patchEffects).not.toHaveBeenCalled();
    key("KeyZ", { key: "z", metaKey: true });
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("⇧E is on the keys sheet", () => {
    expect(TIMELINE_SHORTCUTS).toContainEqual({ keys: "⇧E", action: "Effects in preview on or off" });
  });
});

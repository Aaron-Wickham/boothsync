import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, Shot } from "../api/types";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";
import { ready } from "../test/analysisFixtures";
import { FX } from "../lib/fxFixture";

/**
 * Audit U1: the playhead is not React state of the whole screen. A frame of playback (or a seek, a scrub)
 * renders the playhead line, the timecode and what is on air, never the 2,000-line Timeline screen.
 * The screen's renders are counted through `stepRows`, which it calls once per render.
 */
const renders = vi.hoisted(() => ({ n: 0 }));
vi.mock("../lib/stepRows", async (orig) => {
  const actual = await orig<typeof import("../lib/stepRows")>();
  return {
    ...actual,
    stepRows: (...args: Parameters<typeof actual.stepRows>) => {
      renders.n++;
      return actual.stepRows(...args);
    },
  };
});
vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), getEdit: vi.fn(), getClips: vi.fn(), getExport: vi.fn(), getFraming: vi.fn() },
    subscribe: vi.fn(() => () => {}),
  };
});

import { api } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
const TRACK_W = 1000;

const shot = (start: number, end: number, camera_id: string, recording_id: string): Shot => ({
  start, end, camera_id, recording_id, locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const SHOTS = [shot(0, 400, "c1", "r1"), shot(400, 800, "c2", "r2"), shot(800, 1200, "c1", "r1"), shot(1200, 2000, "c2", "r2")];
const SETTINGS: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const EDIT: Edit = { schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings: SETTINGS, shots: SHOTS, stats: { alive: 50, shots: 4, median_shot_beats: 8, shares: [] }, notes: [] };

beforeEach(() => {
  vi.resetAllMocks();
  renders.n = 0;
  localStorage.setItem("boothsync:tour:drops", "1");
  seeStepTours();
  a.getProject.mockResolvedValue(
    project({
      master_audio: { ...media("/m/master.wav"), duration_s: 2000 },
      cameras: [cam("Cam 1", [rec("r1", { duration_s: 2000 })], "c1"), cam("Cam 2", [rec("r2", { duration_s: 2000 })], "c2")],
      sync: { r1: { ...sync("ok", 0.97), offset_s: 0 }, r2: { ...sync("ok", 0.97), offset_s: 0 } },
    }),
  );
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue({ status: "ready", edit: EDIT, settings: SETTINGS, effects: FX, footage: {}, blocked_reason: null, warning: null });
  a.getClips.mockResolvedValue({ clips: [] });
  a.getExport.mockReturnValue(new Promise(() => {}));
  a.getFraming.mockReturnValue(new Promise(() => {}));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** Waits until the screen has stopped rendering: on a busy Mac a last load can still be on its way, and it isn't the playhead's. */
async function settled() {
  for (let quiet = 0, n = renders.n; quiet < 3; ) {
    await act(() => new Promise<void>((r) => setTimeout(r, 20)));
    quiet = renders.n === n ? quiet + 1 : 0;
    n = renders.n;
  }
}

const ruler = () => screen.getByRole("slider", { name: "Playhead" });

describe("Timeline: the playhead renders only what reads it (audit U1)", () => {
  it("thirty frame steps move the playhead line and the timecode without rendering the screen", async () => {
    render(
      <MemoryRouter initialEntries={["/p/p1/cuts"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByTestId("playhead");
    await settled();
    // one step off where it opened (the music's start, a song's edge: crossing that may render the screen)
    fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight", shiftKey: true });
    await settled();
    const before = renders.n;
    expect(before).toBeGreaterThan(0); // the counter sees the screen's renders
    const line = screen.getByTestId("playhead");
    const timer = screen.getByRole("timer");
    const tc0 = timer.textContent;
    for (let i = 0; i < 30; i++) fireEvent.keyDown(window, { key: "ArrowRight", code: "ArrowRight", shiftKey: true });
    expect(Number(ruler().getAttribute("aria-valuenow"))).toBeGreaterThan(0);
    expect(timer.textContent).not.toBe(tc0);
    expect(screen.getByTestId("playhead")).toBe(line); // the same line, moved
    // the whole screen: not once per step (a cut or a song boundary crossed may render it, and these steps cross none)
    expect(renders.n - before).toBe(0);
  });

  it("a scrub across the tracks renders the screen only where something it shows changes", async () => {
    render(
      <MemoryRouter initialEntries={["/p/p1/cuts"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByTestId("playhead");
    await settled();
    const tracks = screen.getByTestId("tracks");
    tracks.getBoundingClientRect = () => ({ left: 0, top: 0, width: TRACK_W, height: 100, right: TRACK_W, bottom: 100 }) as DOMRect;
    const before = renders.n;
    fireEvent.pointerDown(tracks, { button: 0, clientX: 10, pointerId: 1 });
    // 60 moves inside the first cut (0–400 s is 0–200 px)
    for (let x = 11; x <= 70; x++) fireEvent.pointerMove(window, { clientX: x, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 70, pointerId: 1 });
    expect(Number(ruler().getAttribute("aria-valuenow"))).toBeCloseTo(140, 0);
    expect(renders.n - before).toBeLessThanOrEqual(3); // the press and the release, never per move
  });
});

/** Import and Sync aren't drawn again by a progress tick (C-031): only what shows the progress is. */
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { EngineEvent, Job } from "../api/types";
import { cam, job, project, rec, seeStepTours, sync } from "../test/fixtures";

const drawn = vi.hoisted(() => ({ screen: 0, card: {} as Record<string, number> }));
vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: { ...actual.api, getProject: vi.fn(), projectJobs: vi.fn(), getAnalysis: vi.fn(), waveform: vi.fn(async () => ({ peaks: [] })), getPremiere: vi.fn(async () => ({ installed: false, name: null })) },
    colourApi: { ...actual.colourApi, get: async () => null },
    music: { ...actual.music, settings: async () => null, tracks: async () => null },
    subscribe: vi.fn(),
  };
});
// drawn by the screens themselves, each time they are
vi.mock("./MasterPanel", () => ({ default: () => void drawn.screen++ }));
vi.mock("./SyncInspector", () => ({ default: () => void drawn.screen++ }));
vi.mock("./CameraCard", async (orig) => {
  const actual = await orig<typeof import("./CameraCard")>();
  const Card = actual.default;
  return {
    ...actual,
    default: (p: React.ComponentProps<typeof Card>) => {
      drawn.card[p.camera.id] = (drawn.card[p.camera.id] ?? 0) + 1;
      return <span data-testid={`card-${p.camera.id}`}>{p.jobs.map((j) => Math.round(j.progress * 100)).join()}</span>;
    },
  };
});

import { api, subscribe } from "../api/client";
import App from "../App";

let emit: (e: EngineEvent) => void = () => {};
const running = (progress: number, over: Partial<Job> = {}) => job("j", { kind: "sync", target: "r1", status: "running", progress, ...over });

beforeEach(() => {
  seeStepTours();
  localStorage.setItem("boothsync:tour:import", "1");
  localStorage.setItem("boothsync:tour:sync", "1");
  drawn.screen = 0;
  drawn.card = {};
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  vi.mocked(api.getProject).mockResolvedValue(project({ cameras: [cam("Cam 1", [rec("r1")], "c1"), cam("Cam 2", [rec("r2")], "c2")], sync: { r2: sync("ok") } }));
  vi.mocked(api.projectJobs).mockResolvedValue([running(0.1)]);
});
const at = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
const tick = (progress: number) => act(async () => emit({ type: "job", job: running(progress) }));

it("Import: a tick draws the camera it is about, not the screen or the other cameras", async () => {
  at("/p/p1/import");
  await waitFor(() => expect(screen.getByTestId("card-c1")).toHaveTextContent("10"));
  await act(async () => {});
  const before = { screen: drawn.screen, card: { ...drawn.card } };
  await tick(0.4);
  await waitFor(() => expect(screen.getByTestId("card-c1")).toHaveTextContent("40"));
  expect(drawn.screen).toBe(before.screen);
  expect(drawn.card.c2).toBe(before.card.c2);
});

it("Sync: a tick moves the row's percent and bar without drawing the screen", async () => {
  at("/p/p1/sync");
  expect(await screen.findByText("Syncing 10%")).toBeInTheDocument();
  await act(async () => {});
  const before = drawn.screen;
  await tick(0.4);
  expect(await screen.findByText("Syncing 40%")).toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Sync progress for Cam 1" })).toHaveAttribute("aria-valuenow", "40");
  expect(drawn.screen).toBe(before);
});

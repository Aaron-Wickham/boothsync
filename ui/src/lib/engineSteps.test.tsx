import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import type { Project } from "../api/types";
import { project } from "../test/fixtures";
import { TimelineStatusProvider, useEngineSteps, useSetTimelineStatus, useTimelineStatus } from "./timelineStatus";

vi.mock("../api/client", async (orig) => ({ ...(await orig<typeof import("../api/client")>()), api: { getSteps: vi.fn() } }));
const getSteps = vi.mocked(api.getSteps);

let say: ReturnType<typeof useSetTimelineStatus>;
function Probe({ p, onTimeline }: { p: Project | null; onTimeline: boolean }) {
  useEngineSteps("p1", p, onTimeline);
  say = useSetTimelineStatus();
  return <output>{JSON.stringify(useTimelineStatus())}</output>;
}
const ui = (p: Project | null, onTimeline: boolean) => (
  <TimelineStatusProvider projectId="p1">
    <Probe p={p} onTimeline={onTimeline} />
  </TimelineStatusProvider>
);
const now = () => JSON.parse(screen.getByRole("status").textContent!);

beforeEach(() => {
  getSteps.mockReset();
  getSteps.mockResolvedValue({ done: ["import", "sync", "drops", "cuts", "motion"], drops_todo: 0 });
});

it("Import and Sync show what the engine says, and ask again when the project changes", async () => {
  const { rerender } = render(ui(project(), false));
  await waitFor(() => expect(now()).toEqual({ dropsProgress: { done: true, todo: 0 }, hasEdit: true, exportDone: false, clipsDone: false }));
  getSteps.mockResolvedValue({ done: ["import"], drops_todo: 3 });
  rerender(ui(project(), false));
  await waitFor(() => expect(now()).toMatchObject({ dropsProgress: { done: false, todo: 3 }, hasEdit: false }));
});

it("on the Timeline the engine only fills what the Timeline hasn't said", async () => {
  let answer = (_: { done: string[]; drops_todo: number | null }) => {};
  getSteps.mockReturnValue(new Promise((r) => (answer = r)));
  const { rerender } = render(ui(project(), true));
  act(() => say({ dropsProgress: { done: false, todo: 2 } }));
  await act(async () => answer({ done: ["drops", "cuts", "motion", "export"], drops_todo: 0 }));
  expect(now()).toMatchObject({ dropsProgress: { done: false, todo: 2 }, hasEdit: true, exportDone: true });
  rerender(ui(project(), true));
  expect(getSteps).toHaveBeenCalledTimes(1);
});

it("no answer leaves the marks as they were", async () => {
  getSteps.mockRejectedValue(new Error("gone"));
  render(ui(project(), false));
  await act(async () => {});
  expect(now()).toEqual({});
});

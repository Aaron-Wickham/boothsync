import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { EngineEvent, ExportItem, ExportQueue } from "../api/types";
import type { ProjectState } from "../lib/useProject";
import { job, project } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, subscribe: vi.fn(), exportsApi: { list: vi.fn(), goOn: vi.fn(), order: vi.fn(), retry: vi.fn(), remove: vi.fn(), reveal: vi.fn() } };
});

import { exportsApi, subscribe } from "../api/client";
import { EngineProvider } from "../lib/engine";
import AppFrame from "./AppFrame";
import { quiet } from "../test/quiet";
import { moved } from "./ExportsList";

let emit: (e: EngineEvent) => void = () => {};
const item = (id: string, over: Partial<ExportItem> = {}): ExportItem => ({
  id, project_id: "p1", project_name: "Friday", clip_id: null, label: null, preset: "YouTube 4K", made: { w: 3840, h: 2160, codec: "h264" }, dest: `/x/${id}.mp4`, file: `${id}.mp4`,
  bytes: 1, status: "waiting", error: null, error_code: null, path: null, job: null, ...over,
});
const running = item("a", { status: "running", job: job("ja", { kind: "render", target: "full_set", export: "a", progress: 0.4 }) });
const waits = (id: string, over: Partial<ExportItem> = {}) => item(id, { job: job(`j${id}`, { kind: "render", target: "full_set", export: id, status: "queued", later: true }), ...over });
const has = (items: ExportItem[], paused = false): ExportQueue => ({ paused, items });

async function open(q: ExportQueue) {
  vi.mocked(exportsApi.list).mockResolvedValue(q);
  render(
    <MemoryRouter>
      <EngineProvider>
        <AppFrame>
          <main />
        </AppFrame>
      </EngineProvider>
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole("button", { name: /job|export|failed/i }));
  return screen.getByRole("region", { name: "Exports" });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
});

describe("exports in the Jobs list", () => {
  it("lists what is being saved and what waits, from any project, on the Projects screen too", async () => {
    const list = await open(has([running, waits("b", { project_name: "Saturday", label: "Drop 1", preset: null, made: { w: 1080, h: 1920, codec: "hevc" } })]));
    expect(within(list).getByText("a.mp4")).toBeInTheDocument();
    expect(within(list).getByText("Friday · YouTube 4K")).toBeInTheDocument();
    expect(within(list).getByText("Saturday · Drop 1 · 1080 × 1920 HEVC")).toBeInTheDocument();
    expect(within(list).getByText("40%")).toBeInTheDocument();
    act(() => emit({ type: "job", job: { ...running.job!, progress: 0.55 } }));
    expect(within(list).getByText("55%")).toBeInTheDocument();
    // once: under Exports, not again among the jobs
    expect(screen.queryByRole("heading", { name: /Running|Queued/ })).toBeNull();
  });

  it("isn't there with nothing to say", async () => {
    vi.mocked(exportsApi.list).mockResolvedValue(has([]));
    render(<MemoryRouter><EngineProvider><AppFrame><main /></AppFrame></EngineProvider></MemoryRouter>);
    await waitFor(() => expect(exportsApi.list).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /jobs/i })).toBeNull();
  });

  it("reads the list again when the engine says it changed", async () => {
    const list = await open(has([running]));
    vi.mocked(exportsApi.list).mockResolvedValue(has([item("a", { status: "done", path: "/x/a.mp4" })]));
    act(() => emit({ type: "exports" }));
    await within(list).findByText("Saved (1)");
  });

  it("waits for Continue after a restart", async () => {
    const list = await open(has([item("a"), item("b")], true));
    expect(within(list).getByText("2 left from last time")).toBeInTheDocument();
    vi.mocked(exportsApi.goOn).mockResolvedValue(has([running, waits("b")]));
    await userEvent.click(within(list).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(within(list).queryByText("2 left from last time")).toBeNull());
  });

  it("moves with the arrow keys and by dragging", async () => {
    const list = await open(has([running, waits("b"), waits("c"), waits("d")]));
    vi.mocked(exportsApi.order).mockResolvedValue(has([running, waits("c"), waits("b"), waits("d")]));
    fireEvent.keyDown(within(list).getByRole("button", { name: "Move b.mp4" }), { key: "ArrowDown" });
    expect(exportsApi.order).toHaveBeenLastCalledWith(["c", "b", "d"]);
    await waitFor(() => expect([...list.querySelectorAll("[data-export]")].map((x) => (x as HTMLElement).dataset.export)).toEqual(["c", "b", "d"]));
    // jsdom has no layout: each row's middle is at 0, so any place under it is past them all
    const grip = within(list).getByRole("button", { name: "Move c.mp4" });
    const sent = vi.mocked(exportsApi.order).mock.calls.length;
    fireEvent.pointerDown(grip, { pointerId: 1 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientY: 50 });
    fireEvent.blur(window); // another app came to the front: the release never arrives, and nothing was moved
    fireEvent.pointerUp(grip, { pointerId: 1 });
    expect(exportsApi.order).toHaveBeenCalledTimes(sent);
    fireEvent.pointerDown(grip, { pointerId: 1 });
    fireEvent.pointerMove(grip, { pointerId: 1, clientY: 50 });
    fireEvent.pointerUp(grip, { pointerId: 1 });
    expect(exportsApi.order).toHaveBeenLastCalledWith(["b", "d", "c"]);
    await quiet();
  });

  it("another project's failed export isn't counted on this one", async () => {
    vi.mocked(exportsApi.list).mockResolvedValue(has([item("b", { status: "failed", project_id: "p2" })]));
    const mine = project({ id: "p1" });
    const state = { project: mine, jobs: [], loading: false, upsertJob: () => {}, refetch: async () => mine } as unknown as ProjectState;
    render(
      <MemoryRouter>
        <EngineProvider>
          <AppFrame projectId="p1" state={state}>
            <main />
          </AppFrame>
        </EngineProvider>
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole("button", { name: /jobs/i }));
    await screen.findByRole("region", { name: "Exports" }); // it is in the list
    expect(document.querySelector(".jobs-btn")).not.toHaveTextContent("failed");
  });

  it("cancels, says why one failed and tries it again, and shows a saved one", async () => {
    const list = await open(has([running, item("b", { status: "failed", error: "JobError: Cam 1's drive isn't connected.", error_code: "said" }), item("c", { status: "done", path: "/x/c.mp4" })]));
    expect(within(list).getByText("Cam 1's drive isn't connected.")).toBeInTheDocument();
    vi.mocked(exportsApi.remove).mockResolvedValue(has([]));
    vi.mocked(exportsApi.reveal).mockResolvedValue(undefined);
    vi.mocked(exportsApi.retry).mockRejectedValue(new ApiError(409, "copy_gone", "Its copy is gone. Add it again."));
    await userEvent.click(within(list).getByRole("button", { name: "Try again b.mp4" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Its copy is gone. Add it again.");
    await userEvent.click(within(list).getByRole("button", { name: /Saved/ }));
    await userEvent.click(within(list).getByRole("button", { name: "Show c.mp4 in Finder" }));
    expect(exportsApi.reveal).toHaveBeenCalledWith("c");
    await userEvent.click(within(list).getByRole("button", { name: "Cancel a.mp4" }));
    expect(exportsApi.remove).toHaveBeenCalledWith("a");
  });
});

it("moves an id among the others", () => {
  expect(moved(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  expect(moved(["a", "b", "c"], "c", 0)).toEqual(["c", "a", "b"]);
  expect(moved(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
});

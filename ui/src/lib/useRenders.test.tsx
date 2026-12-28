/** Which save a panel shows: the newest of its own, whoever started it. */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Job } from "../api/types";
import { ToastProvider } from "../ui/Toast";

vi.mock("../api/client", async (orig) => ({ ...(await orig<typeof import("../api/client")>()), startRender: vi.fn(), renderResult: vi.fn() }));

import { renderResult, startRender } from "../api/client";
import { JobsContext } from "./useProject";
import { FULL_SET, useRenders } from "./useRenders";

const job = (id: string, status: string, later = false) => ({ id, kind: "render", project_id: "p1", target: FULL_SET, status, progress: 0, message: "", error: null, later }) as unknown as Job;
let jobs: Job[];
const wrapper = ({ children }: { children: ReactNode }) => (
  <ToastProvider>
    <JobsContext.Provider value={jobs}>{children}</JobsContext.Provider>
  </ToastProvider>
);
const mount = async () => {
  const hook = renderHook(() => useRenders("p1"), { wrapper });
  await act(async () => void (await hook.result.current.start(FULL_SET)));
  return hook;
};

beforeEach(() => {
  vi.resetAllMocks();
  jobs = [];
  vi.mocked(startRender).mockResolvedValue(job("a", "queued"));
  vi.mocked(renderResult).mockImplementation(async (_p, id) => ({ path: `/x/${id}.mp4`, notes: [] }) as never);
});

it("a save tried again from Jobs takes the failed one's place", async () => {
  const { result, rerender } = await mount();
  expect(result.current.active(FULL_SET)).toBe(true); // before the list of jobs has it
  jobs = [job("a", "failed"), job("b", "running")];
  rerender();
  expect(result.current.state(FULL_SET).job?.id).toBe("b");
  expect(result.current.active(FULL_SET)).toBe(true);
});

it("one from the line is shown once it runs, and its file when it is done", async () => {
  const { result, rerender } = await mount();
  jobs = [job("a", "done"), job("b", "queued", true)];
  rerender();
  expect(result.current.state(FULL_SET).job?.id).toBe("a");
  jobs = [job("a", "done"), job("b", "done", true)];
  rerender();
  await waitFor(() => expect(result.current.state(FULL_SET).result?.path).toBe("/x/b.mp4"));
});

it("says when the line it joined is waiting to be continued", async () => {
  const { result } = await mount();
  vi.mocked(startRender).mockResolvedValue({ id: "x" } as never);
  let said: unknown;
  await act(async () => void (said = await result.current.queue(FULL_SET)));
  expect(said).toBe("waiting");
  vi.mocked(startRender).mockResolvedValue(job("c", "queued", true));
  await act(async () => void (said = await result.current.queue(FULL_SET)));
  expect(said).toBe(true);
});

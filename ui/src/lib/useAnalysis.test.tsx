import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AnalysisView } from "../api/types";
import { job } from "../test/fixtures";

const h = vi.hoisted(() => ({ emit: (_: unknown) => {} }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.emit = fn) }));
import { api } from "../api/client";
import { useAnalysis } from "./useAnalysis";

const get = vi.spyOn(api, "getAnalysis");
const running = { status: "running", job_id: "a1", progress: 0.9, message: "" } as AnalysisView;
const failed = { status: "failed", job_id: "a1", progress: null, detail: "boom" } as unknown as AnalysisView;
const ended = () => act(async () => h.emit({ type: "job", job: job("a1", { kind: "analyze", project_id: "p1", status: "failed" }) }));

beforeEach(() => {
  vi.useFakeTimers();
  get.mockReset().mockResolvedValue(running);
});
afterEach(() => void vi.useRealTimers());

it("a result that couldn't be read is asked for again, and said once it is here", async () => {
  const say = vi.fn();
  const { result } = renderHook(() => useAnalysis("p1", { masterKey: "m", onAnnounce: say }));
  await act(async () => {});
  get.mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy")).mockResolvedValue(failed);
  await ended();
  expect(result.current.error).not.toBeNull();
  expect(result.current.view?.status).toBe("running");
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(result.current.view?.status).toBe("failed");
  expect(result.current.error).toBeNull();
  expect(say).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(4);
});

it("gives up after a few, and never asks once the screen is gone", async () => {
  const { unmount } = renderHook(() => useAnalysis("p1", { masterKey: "m" }));
  await act(async () => {});
  get.mockRejectedValue(new Error("busy"));
  await ended();
  await act(() => vi.advanceTimersByTimeAsync(600_000));
  const asked = get.mock.calls.length;
  expect(asked).toBe(5);
  await ended();
  unmount();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(get.mock.calls.length).toBe(asked + 1);
});

it("an edit's answer from before the run ended doesn't stand in for its result", async () => {
  const { result } = renderHook(() => useAnalysis("p1", { masterKey: "m" }));
  await act(async () => {});
  let late = (_: AnalysisView) => {};
  get.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValue(failed);
  await ended();
  await act(async () => result.current.accept(running));
  await act(async () => late(failed));
  expect(result.current.view?.status).toBe("failed");
});

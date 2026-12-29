import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { holdTimers, pass } from "../test/quiet";
import { around, PEAKS_DEBOUNCE_MS, useMasterPeaks } from "./useMasterPeaks";

beforeEach(() => {
  holdTimers();
  vi.restoreAllMocks();
  vi.spyOn(api, "waveform").mockImplementation(async (_p, _s, _a, _b, n) => ({ peaks: new Array(2 * (n ?? 0)).fill(0) }));
});
afterEach(() => void vi.useRealTimers());

it("asks for as much again on each side, inside the music and the engine's limit", () => {
  expect(around(100, 200, 1000, 800)).toEqual({ a: 0, b: 300, n: 2400 });
  expect(around(0, 1000, 1000, 800)).toEqual({ a: 0, b: 1000, n: 800 });
  const wide = around(400, 500, 1000, 3000);
  expect(wide.n).toBe(4000);
  expect(wide.n / (wide.b - wide.a)).toBeCloseTo(30, 1);
});

it("a pan inside what is held asks for nothing; past it, and at another zoom, it does", async () => {
  const calls = vi.mocked(api.waveform).mock.calls;
  const { result, rerender } = renderHook(({ s, e }) => useMasterPeaks("p", true, { start: s, end: e }, 1000, 800), { initialProps: { s: 300, e: 400 } });
  await waitFor(() => expect(result.current.span).not.toBeNull());
  expect(result.current.span).toMatchObject({ start: 200, end: 500 });
  rerender({ s: 390, e: 490 });
  await pass(PEAKS_DEBOUNCE_MS * 2);
  expect(calls).toHaveLength(1);
  rerender({ s: 450, e: 550 });
  await waitFor(() => expect(result.current.span).toMatchObject({ start: 350, end: 650 }));
  rerender({ s: 475, e: 525 });
  await waitFor(() => expect(result.current.span).toMatchObject({ start: 425, end: 575 }));
  expect(calls).toHaveLength(3);
});

it("other music in its place is asked for", async () => {
  const calls = vi.mocked(api.waveform).mock.calls;
  const { result, rerender } = renderHook(({ m }) => useMasterPeaks("p", true, { start: 0, end: 100 }, 100, 800, m), { initialProps: { m: "a" } });
  await waitFor(() => expect(result.current.span).not.toBeNull());
  rerender({ m: "b" });
  await waitFor(() => expect(calls).toHaveLength(2));
  await pass(PEAKS_DEBOUNCE_MS * 2);
  expect(calls).toHaveLength(2);
});

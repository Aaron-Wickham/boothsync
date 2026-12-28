/** A video saved right after a change has that change: `settled` waits until the engine has it. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Recipe, VideoView } from "../api/types";

vi.mock("../api/client", async (orig) => ({ ...(await orig<typeof import("../api/client")>()), videoApi: { get: vi.fn(), put: vi.fn() } }));

import { videoApi } from "../api/client";
import { useExportVideo } from "./useExportVideo";

const v = vi.mocked(videoApi);
const as = (size: string) => ({ recipe: { size } }) as unknown as VideoView;
const size = (s: string) => (r: Recipe) => ({ ...r, size: s }) as Recipe;
let puts: { size: string; done: (v: VideoView) => void; fail: (e: Error) => void }[];

beforeEach(() => {
  vi.resetAllMocks();
  puts = [];
  v.get.mockResolvedValue(as("1080"));
  v.put.mockImplementation((_p, _w, r) => new Promise((done, fail) => puts.push({ size: r!.size, done, fail })));
});

const mount = async () => {
  const hook = renderHook(() => useExportVideo("p1", "clip"));
  await waitFor(() => expect(hook.result.current.view).not.toBeNull());
  return hook;
};

it("waits for the last of the changes, also one made while another saves", async () => {
  const { result } = await mount();
  await expect(result.current.settled()).resolves.toBe(true);
  act(() => result.current.change(size("720")));
  act(() => result.current.change(size("480")));
  const said = vi.fn();
  void result.current.settled().then(said);
  await act(async () => puts[0].done(as("720")));
  await waitFor(() => expect(puts).toHaveLength(2));
  expect(said).not.toHaveBeenCalled();
  await act(async () => puts[1].done(as("480")));
  await waitFor(() => expect(said).toHaveBeenCalledWith(true));
});

it("says no when a change wasn't taken", async () => {
  const { result } = await mount();
  act(() => result.current.change(size("720")));
  const said = result.current.settled();
  await act(async () => puts[0].fail(new Error("offline")));
  await expect(said).resolves.toBe(false);
  await waitFor(() => expect(result.current.error).not.toBeNull());
  await expect(result.current.settled()).resolves.toBe(true); // it was put back: what shows is what is saved
});

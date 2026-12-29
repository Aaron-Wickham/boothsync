/** A video saved right after a change has that change: `settled` waits until the engine has it. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Recipe, VideoView } from "../api/types";

vi.mock("../api/client", async (orig) => ({ ...(await orig<typeof import("../api/client")>()), videoApi: { get: vi.fn(), put: vi.fn() } }));

import { videoApi } from "../api/client";
import { SettingStepsContext, type Landed } from "./settingSteps";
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

it("a change made before the engine's new answer is made on top of the last one, not on the old answer", async () => {
  const answers: ((v: VideoView) => void)[] = [];
  const kept: Recipe[] = [];
  const save = async (r: Recipe) => (kept.push(r), true);
  const hook = renderHook(() => useExportVideo("p1", "set", { save }));
  await waitFor(() => expect(hook.result.current.view).not.toBeNull());
  v.get.mockImplementation(() => new Promise((done) => answers.push(done)));
  await act(async () => hook.result.current.change(size("720")));
  await waitFor(() => expect(answers).toHaveLength(1)); // saved, and the new view asked for
  await act(async () => hook.result.current.change((r) => ({ ...r, mono: true })));
  expect(kept.at(-1)).toMatchObject({ size: "720", mono: true });
  expect(hook.result.current.recipe).toMatchObject({ size: "720", mono: true });
});

it("a clip video's change is a step the screen can undo, and what shows follows", async () => {
  const landed: Landed[] = [];
  const change = async (_label: string, run: () => Promise<Landed | null>) => !!landed.push((await run())!);
  const wrapper = ({ children }: { children: ReactNode }) => createElement(SettingStepsContext.Provider, { value: { save: vi.fn(), change } }, children);
  let kept = "1080";
  v.get.mockImplementation(async () => as(kept));
  v.put.mockImplementation(async (_p, _w, r) => as((kept = r!.size)));
  const { result } = renderHook(() => useExportVideo("p1", "clip"), { wrapper });
  await waitFor(() => expect(result.current.view).not.toBeNull());
  await act(async () => result.current.change(size("720")));
  expect(landed).toHaveLength(1);
  await act(async () => void (await landed[0].undo()));
  expect(kept).toBe("1080");
  await waitFor(() => expect(result.current.recipe).toEqual({ size: "1080" }));
  await act(async () => void (await landed[0].redo()));
  await waitFor(() => expect(result.current.recipe).toEqual({ size: "720" }));
});

it("a change that wasn't taken goes off the screen, also when the engine can't be read again", async () => {
  const { result } = await mount();
  v.get.mockRejectedValue(new Error("offline"));
  act(() => result.current.change(size("720")));
  expect(result.current.recipe).toMatchObject({ size: "720" });
  await act(async () => puts[0].fail(new Error("offline")));
  await waitFor(() => expect(result.current.error).not.toBeNull());
  await expect(result.current.settled()).resolves.toBe(true);
  expect(result.current.recipe).toMatchObject({ size: "1080" });
});

it("a project opened while the last one's change saves still gets its own settings", async () => {
  const { result, rerender } = renderHook(({ id }) => useExportVideo(id, "clip"), { initialProps: { id: "p1" } });
  await waitFor(() => expect(result.current.view).not.toBeNull());
  act(() => result.current.change(size("720")));
  await waitFor(() => expect(puts).toHaveLength(1));
  v.get.mockResolvedValue(as("2160"));
  rerender({ id: "p2" });
  await act(async () => puts[0].done(as("720")));
  await waitFor(() => expect(result.current.recipe).toEqual({ size: "2160" }));
});

/** The color view when answers cross: what shows is what the engine has, and "busy" lasts as long as a change is out. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ColourSettings } from "../api/types";

vi.mock("./engine", () => ({ useEngineEvents: () => {}, useEngineLost: () => false }));
import { colourApi } from "../api/client";
import { useColour } from "./colour";

const as = (name: string) => ({ cameras: [], look: { name, strength: 100 } }) as unknown as ColourSettings;
function later<T>() {
  let done!: (v: T) => void;
  let fail!: (e: Error) => void;
  const p = new Promise<T>((a, b) => ((done = a), (fail = b)));
  return { p, done, fail };
}
const get = vi.spyOn(colourApi, "get");
beforeEach(() => void get.mockReset().mockResolvedValue(as("natural")));
const mount = async () => {
  const hook = renderHook(() => useColour("p1"));
  await waitFor(() => expect(hook.result.current.view).not.toBeNull());
  return hook;
};

it("is busy until the last of two changes has answered", async () => {
  const { result } = await mount();
  const [one, two] = [later<ColourSettings>(), later<ColourSettings>()];
  act(() => void result.current.run(() => one.p));
  act(() => void result.current.run(() => two.p));
  await act(async () => one.done(as("warm")));
  expect(result.current.busy).toBe(true);
  await act(async () => two.done(as("cold")));
  expect(result.current.busy).toBe(false);
  expect(result.current.view!.look.name).toBe("cold");
});

it("a read passed by a change that then failed is asked for again", async () => {
  const { result } = await mount();
  const [read, change] = [later<ColourSettings>(), later<ColourSettings>()];
  get.mockReturnValueOnce(read.p);
  act(() => result.current.refetch()); // the project changed
  await act(async () => {});
  act(() => void result.current.run(() => change.p));
  await act(async () => read.done(as("changed elsewhere")));
  get.mockResolvedValue(as("changed elsewhere"));
  await act(async () => change.fail(new Error("no")));
  await waitFor(() => expect(result.current.view!.look.name).toBe("changed elsewhere"));
});

it("a change that answers after a later one is not lost: the color is read again", async () => {
  const { result } = await mount();
  const [one, two] = [later<ColourSettings>(), later<ColourSettings>()];
  act(() => void result.current.run(() => one.p));
  act(() => void result.current.run(() => two.p));
  await act(async () => two.done(as("second only")));
  get.mockResolvedValue(as("both"));
  await act(async () => one.done(as("first only")));
  await waitFor(() => expect(result.current.view!.look.name).toBe("both"));
});

it("an answer for the project just left never shows on the next one", async () => {
  const { result, rerender } = renderHook(({ id }) => useColour(id), { initialProps: { id: "p1" } });
  await waitFor(() => expect(result.current.view).not.toBeNull());
  const change = later<ColourSettings>();
  act(() => void result.current.run(() => change.p));
  get.mockResolvedValue(as("of p2"));
  rerender({ id: "p2" });
  await waitFor(() => expect(result.current.view!.look.name).toBe("of p2"));
  get.mockReturnValue(new Promise(() => {})); // no later read to hide it
  await act(async () => change.done(as("of p1")));
  expect(result.current.view!.look.name).toBe("of p2");
  expect(result.current.busy).toBe(false);
});

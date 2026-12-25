import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ColourSettings, ColourView } from "../api/types";
import { colourStep, matchBefore } from "./exportSteps";
import { couldnt, useSettingHistory } from "./settingSteps";

const setup = () => {
  const onFail = vi.fn();
  const h = renderHook(({ id }) => useSettingHistory(id, onFail), { initialProps: { id: "p1" } });
  let value = 100;
  const to = (v: number) => async () => {
    value = v;
    return true;
  };
  return { h, onFail, to, value: () => value };
};

describe("settings saved outside the edit", () => {
  it("each change is a step: undone newest first, redone in order", async () => {
    const { h, to, value } = setup();
    await act(() => h.result.current.save("Cam 1 motion 50%", to(50), to(100)));
    await act(() => h.result.current.save("Cam 1 motion 20%", to(20), to(50)));
    expect(h.result.current.undoLabel).toBe("Cam 1 motion 20%");
    await act(() => h.result.current.undo());
    expect(value()).toBe(50);
    await act(() => h.result.current.undo());
    expect(value()).toBe(100);
    expect(h.result.current.undoAt).toBeNull();
    await act(() => h.result.current.redo());
    expect(value()).toBe(50);
    expect(h.result.current.redoLabel).toBe("Cam 1 motion 20%");
  });
  it("a step whose camera was removed is dropped, so the one before it can be taken back", async () => {
    const { h, onFail, to, value } = setup();
    const gone = () => Promise.reject(Object.assign(new Error("gone"), { status: 404 }));
    await act(() => h.result.current.save("Look", to(50), to(100)));
    await act(() => h.result.current.save("Cam 1 role", to(20), gone));
    await act(() => h.result.current.undo());
    expect(onFail).toHaveBeenCalledWith("undo", "Cam 1 role", true);
    expect(couldnt("undo", "Cam 1 role", true)).toBe("Can't undo “Cam 1 role”: it was removed.");
    expect(h.result.current.undoLabel).toBe("Look");
    await act(() => h.result.current.undo());
    expect(value()).toBe(100);
  });
  it("can be undone while it is still saving, and never overtakes it", async () => {
    const { h, to, value } = setup();
    let land = () => {};
    const slow = () => new Promise<boolean>((r) => (land = () => void to(50)().then(r)));
    let both: Promise<unknown> = Promise.resolve();
    act(() => void (both = h.result.current.save("Mic distance", slow, to(100))));
    expect(h.result.current.undoLabel).toBe("Mic distance");
    let undone: Promise<unknown> = Promise.resolve();
    act(() => void (undone = h.result.current.undo()));
    await act(async () => {
      await Promise.resolve();
      land();
      await both;
      await undone;
    });
    expect(value()).toBe(100);
    expect(h.result.current.redoLabel).toBe("Mic distance");
  });
  it("a refused change is no step; a refused undo stays where it was and is said", async () => {
    const { h, onFail, to } = setup();
    await act(() => h.result.current.save("Look", async () => false, to(1)));
    expect(h.result.current.undoAt).toBeNull();
    await act(() => h.result.current.save("Look", () => Promise.reject(new Error("no")), to(1)).catch(() => false));
    expect(h.result.current.undoAt).toBeNull();
    await act(() => h.result.current.save("Look", to(2), () => Promise.reject(new Error("offline"))));
    await act(() => h.result.current.undo());
    expect(onFail).toHaveBeenCalledWith("undo", "Look", false);
    expect(h.result.current.undoLabel).toBe("Look");
  });
  it("another project starts with no steps", async () => {
    const { h, to } = setup();
    await act(() => h.result.current.save("Look", to(2), to(1)));
    h.rerender({ id: "p2" });
    expect(h.result.current.undoAt).toBeNull();
  });
});

describe("what takes an Export change back", () => {
  it("Match colour: the same keys; an automatic reference goes back to automatic", () => {
    const was = { on: true, reference_id: "c1", reference_auto: true, strength: 80, cameras: [] } as ColourView;
    expect(matchBefore(was, { reference_id: "c2" })).toEqual({ reference_id: null });
    expect(matchBefore({ ...was, reference_auto: false }, { reference_id: "c2" })).toEqual({ reference_id: "c1" });
    expect(matchBefore(was, { strength: 20 })).toEqual({ strength: 80 });
    expect(matchBefore(was, { on: false })).toEqual({ on: true });
  });
  it("the look and how a camera was filmed are steps; a colour file kept for every project is not", () => {
    const was = { look: { name: "natural", strength: 100 }, cameras: [{ camera_id: "c1", choice: null, own_file: false }] } as unknown as ColourSettings;
    const run = vi.fn();
    expect(colourStep(was, { ...was, look: { name: "warm", strength: 100 } }, run)?.label).toBe("Look");
    expect(colourStep(was, { ...was, look: { name: "natural", strength: 40 } }, run)?.label).toBe("Look strength");
    expect(colourStep(was, { ...was, cameras: [{ ...was.cameras[0], choice: "log" }] }, run)?.label).toBe("How it was filmed");
    expect(colourStep(was, { ...was, cameras: [{ ...was.cameras[0], own_file: true }] }, run)).toBeNull();
  });
});

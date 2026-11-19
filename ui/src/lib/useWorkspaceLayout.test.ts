import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LAYOUT, SIDE_W, TIMELINE_PRESET_H, loadLayout, sanitize, useWorkspaceLayout, videoMax } from "./useWorkspaceLayout";

const clear = () => Object.keys(localStorage).filter((k) => k.startsWith("multicut:layout:")).forEach((k) => localStorage.removeItem(k));
beforeEach(clear);
afterEach(() => {
  clear();
  vi.restoreAllMocks();
});

describe("useWorkspaceLayout", () => {
  it("starts from the defaults with nothing stored", () => {
    const { result } = renderHook(() => useWorkspaceLayout("cuts"));
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    expect(result.current.mine).toBeNull();
  });

  it("clamps the panel width and the picture height", () => {
    const { result } = renderHook(() => useWorkspaceLayout("cuts"));
    act(() => result.current.setSideW(9999));
    expect(result.current.layout.sideW).toBe(SIDE_W.max);
    act(() => result.current.setSideW(10));
    expect(result.current.layout.sideW).toBe(SIDE_W.min);
    act(() => result.current.setVideoH(99999));
    expect(result.current.layout.videoH).toBe(videoMax());
    act(() => result.current.setVideoH(null));
    expect(result.current.layout.videoH).toBeNull();
  });

  it("remembers each step on its own, and reads it back on the first render", () => {
    const cuts = renderHook(() => useWorkspaceLayout("cuts"));
    act(() => cuts.result.current.toggleSide());
    expect(JSON.parse(localStorage.getItem("multicut:layout:cuts")!).sideCollapsed).toBe(true);
    expect(loadLayout("drops").sideCollapsed).toBe(false);
    const again = renderHook(() => useWorkspaceLayout("cuts"));
    expect(again.result.current.layout.sideCollapsed).toBe(true);
  });

  it("switching step shows that step's layout straight away", () => {
    const { result, rerender } = renderHook(({ step }) => useWorkspaceLayout(step), { initialProps: { step: "cuts" } });
    act(() => result.current.setSide("left"));
    rerender({ step: "drops" });
    expect(result.current.layout.side).toBe("right");
    rerender({ step: "cuts" });
    expect(result.current.layout.side).toBe("left");
  });

  it("works when storage throws (private window, blocked data)", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useWorkspaceLayout("cuts"));
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    act(() => result.current.setSideW(400));
    expect(result.current.layout.sideW).toBe(400);
  });

  it("presets: Timeline is a short picture, Watch folds the panel; both keep the side", () => {
    const { result } = renderHook(() => useWorkspaceLayout("cuts"));
    act(() => result.current.setSide("left"));
    act(() => result.current.applyPreset("timeline"));
    expect(result.current.layout).toMatchObject({ preset: "timeline", videoH: TIMELINE_PRESET_H, sideCollapsed: false, side: "left" });
    act(() => result.current.applyPreset("watch"));
    expect(result.current.layout).toMatchObject({ preset: "watch", sideCollapsed: true, side: "left" });
    expect(result.current.layout.videoH).toBe(videoMax());
  });

  it("a hand-made arrangement is My layout, kept through presets and Reset", () => {
    const { result } = renderHook(() => useWorkspaceLayout("cuts"));
    act(() => result.current.setSideW(400));
    expect(result.current.layout.preset).toBe("custom");
    expect(result.current.mine).toMatchObject({ sideW: 400 });
    act(() => result.current.reset());
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    act(() => result.current.applyPreset("custom"));
    expect(result.current.layout).toMatchObject({ preset: "custom", sideW: 400 });
  });

  it("a stored layout is made safe", () => {
    expect(sanitize({ sideW: "wide", side: "up", preset: "x", videoH: 5 })).toEqual({ ...DEFAULT_LAYOUT, videoH: 140 });
    expect(sanitize(null)).toEqual(DEFAULT_LAYOUT);
  });
});

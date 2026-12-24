import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushStorage, SETTLE_MS } from "./storage";
import { DEFAULT_LAYOUT, SIDE_W, TIMELINE_PRESET_H, loadLayout, sanitize, useWorkspaceLayout, videoMax } from "./useWorkspaceLayout";

const clear = () => Object.keys(localStorage).filter((k) => k.startsWith("boothsync:layout:")).forEach((k) => localStorage.removeItem(k));
beforeEach(clear);
afterEach(() => {
  clear();
  vi.restoreAllMocks();
});

describe("useWorkspaceLayout", () => {
  it("starts from the defaults with nothing stored", () => {
    const { result } = renderHook(() => useWorkspaceLayout());
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    expect(result.current.mine).toBeNull();
  });

  it("clamps the panel width and the picture height", () => {
    const { result } = renderHook(() => useWorkspaceLayout());
    act(() => result.current.setSideW(9999));
    expect(result.current.layout.sideW).toBe(SIDE_W.max);
    act(() => result.current.setSideW(10));
    expect(result.current.layout.sideW).toBe(SIDE_W.min);
    act(() => result.current.setVideoH(99999));
    expect(result.current.layout.videoH).toBe(videoMax());
    act(() => result.current.setVideoH(null));
    expect(result.current.layout.videoH).toBeNull();
  });

  it("is one layout for every step, read back on the first render", () => {
    const first = renderHook(() => useWorkspaceLayout());
    act(() => first.result.current.toggleSide());
    expect(JSON.parse(localStorage.getItem("boothsync:layout:all")!).sideCollapsed).toBe(true);
    expect(loadLayout().sideCollapsed).toBe(true);
    expect(renderHook(() => useWorkspaceLayout()).result.current.layout.sideCollapsed).toBe(true);
  });

  it("starts from a layout kept per step by an older version, until the shared one is saved", () => {
    localStorage.setItem("boothsync:layout:motion", JSON.stringify({ sideW: 410, preset: "custom" }));
    localStorage.setItem("boothsync:layout:motion:mine", JSON.stringify({ sideW: 410 }));
    const { result } = renderHook(() => useWorkspaceLayout());
    expect(result.current.layout.sideW).toBe(410);
    expect(result.current.mine).toMatchObject({ sideW: 410 });
    act(() => result.current.reset());
    expect(loadLayout().sideW).toBe(SIDE_W.def);
  });

  it("works when storage throws (private window, blocked data)", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useWorkspaceLayout());
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    act(() => result.current.setSideW(400));
    expect(result.current.layout.sideW).toBe(400);
  });

  it("presets: Timeline is a short picture, Watch folds the panel; both keep the side", () => {
    const { result } = renderHook(() => useWorkspaceLayout());
    act(() => result.current.setSide("left"));
    act(() => result.current.applyPreset("timeline"));
    expect(result.current.layout).toMatchObject({ preset: "timeline", videoH: TIMELINE_PRESET_H, sideCollapsed: false, side: "left" });
    act(() => result.current.applyPreset("watch"));
    expect(result.current.layout).toMatchObject({ preset: "watch", sideCollapsed: true, side: "left" });
    expect(result.current.layout.videoH).toBe(videoMax());
  });

  it("a hand-made arrangement is My layout, kept through presets and Reset", () => {
    const { result } = renderHook(() => useWorkspaceLayout());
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

describe("useWorkspaceLayout: storage and small windows (U5, U13)", () => {
  const setHeight = (h: number) => {
    Object.defineProperty(window, "innerHeight", { value: h, configurable: true });
    window.dispatchEvent(new Event("resize"));
  };
  let was = 0;
  beforeEach(() => {
    was = window.innerHeight;
    flushStorage();
    clear();
  });
  afterEach(() => {
    Object.defineProperty(window, "innerHeight", { value: was, configurable: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("a drag is stored once it settles, not on every pixel", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useWorkspaceLayout());
    const set = vi.spyOn(Storage.prototype, "setItem");
    for (let w = 300; w <= 360; w += 2) act(() => result.current.setSideW(w));
    expect(result.current.layout.sideW).toBe(360); // the screen follows the drag
    expect(set).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(SETTLE_MS));
    expect(set).toHaveBeenCalledTimes(2); // the layout and My layout, once each
    expect(JSON.parse(localStorage.getItem("boothsync:layout:all")!).sideW).toBe(360);
    // a hook mounted before the write still reads the dragged value
    act(() => result.current.setSideW(400));
    expect(renderHook(() => useWorkspaceLayout()).result.current.layout.sideW).toBe(400);
  });

  it("a click (fold, preset) is stored at once", () => {
    const { result } = renderHook(() => useWorkspaceLayout());
    act(() => result.current.toggleVideo());
    expect(JSON.parse(localStorage.getItem("boothsync:layout:all")!).videoCollapsed).toBe(true);
  });

  it("a picture height stored on a big screen is held to what a small window allows, on load", () => {
    localStorage.setItem("boothsync:layout:all", JSON.stringify({ videoH: 900, preset: "custom" }));
    setHeight(700);
    const { result } = renderHook(() => useWorkspaceLayout());
    expect(result.current.layout.videoH).toBe(videoMax(700));
    expect(videoMax(700)).toBeLessThan(900);
  });

  it("and when the window is made smaller; the height comes back when it grows again", () => {
    setHeight(1400);
    const { result } = renderHook(() => useWorkspaceLayout());
    act(() => result.current.setVideoH(800));
    expect(result.current.layout.videoH).toBe(800);
    act(() => setHeight(700));
    expect(result.current.layout.videoH).toBe(videoMax(700));
    act(() => setHeight(1400));
    expect(result.current.layout.videoH).toBe(800);
  });
});

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { topLayerOpen, useLayer } from "../ui/layers";
import { useWindowDrag } from "./useWindowDrag";

const fire = (type: string, init: PointerEventInit = {}) => act(() => void window.dispatchEvent(new MouseEvent(type, init) as PointerEvent));

describe("useWindowDrag", () => {
  it("a release applies the drag and ends it; nothing is heard after", () => {
    const d = { move: vi.fn(), up: vi.fn(), cancel: vi.fn(), end: vi.fn() };
    const { result } = renderHook(() => useWindowDrag());
    act(() => void result.current(d));
    fire("pointermove");
    fire("pointerup");
    expect(d.move).toHaveBeenCalledTimes(1);
    expect(d.up).toHaveBeenCalledTimes(1);
    expect(d.end).toHaveBeenCalledTimes(1);
    expect(d.cancel).not.toHaveBeenCalled();
    fire("pointermove");
    fire("pointerup");
    expect(d.move).toHaveBeenCalledTimes(1);
    expect(d.up).toHaveBeenCalledTimes(1);
  });

  it("pointercancel and a window that loses focus cancel it: never applied, always ended", () => {
    for (const how of ["pointercancel", "blur"]) {
      const d = { move: vi.fn(), up: vi.fn(), cancel: vi.fn(), end: vi.fn() };
      const { result } = renderHook(() => useWindowDrag());
      act(() => void result.current(d));
      fire(how);
      expect(d.up).not.toHaveBeenCalled();
      expect(d.cancel).toHaveBeenCalledTimes(1);
      expect(d.end).toHaveBeenCalledTimes(1);
      fire("pointermove");
      expect(d.move).not.toHaveBeenCalled();
    }
  });

  it("unmounting mid-drag takes the listeners off (as a cancel)", () => {
    const d = { move: vi.fn(), up: vi.fn(), cancel: vi.fn(), end: vi.fn() };
    const { result, unmount } = renderHook(() => useWindowDrag());
    act(() => void result.current(d));
    unmount();
    expect(d.cancel).toHaveBeenCalledTimes(1);
    expect(d.end).toHaveBeenCalledTimes(1);
    fire("pointermove");
    fire("pointerup");
    expect(d.move).not.toHaveBeenCalled();
    expect(d.up).not.toHaveBeenCalled();
  });

  it("the function it returns cancels by hand (Esc), once", () => {
    const d = { cancel: vi.fn(), end: vi.fn() };
    const { result } = renderHook(() => useWindowDrag());
    let stop = () => {};
    act(() => void (stop = result.current(d)));
    act(() => stop());
    act(() => stop());
    expect(d.cancel).toHaveBeenCalledTimes(1);
    expect(d.end).toHaveBeenCalledTimes(1);
  });

  const parts = () => ({ move: vi.fn(), up: vi.fn(), cancel: vi.fn(), end: vi.fn() });
  const press = (key: string, target: EventTarget = window) => {
    const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => void target.dispatchEvent(e));
    return e;
  };

  it("Esc cancels the drag, not the dialog around it nor the screen behind it", () => {
    const d = parts();
    const close = vi.fn();
    const screenKey = vi.fn();
    window.addEventListener("keydown", screenKey);
    const { result, unmount } = renderHook(() => {
      useLayer(true, close, true);
      return useWindowDrag();
    });
    act(() => void result.current(d));
    press("Escape");
    expect(d.cancel).toHaveBeenCalledTimes(1);
    expect(d.end).toHaveBeenCalledExactlyOnceWith(true);
    expect(close).not.toHaveBeenCalled();
    expect(screenKey).not.toHaveBeenCalled();
    fire("pointerup");
    expect(d.up).not.toHaveBeenCalled();
    press("Escape"); // the drag is over: the next one is the dialog's
    expect(close).toHaveBeenCalledTimes(1);
    unmount();
    window.removeEventListener("keydown", screenKey);
  });

  it("no other key acts while a drag is on, but ⌥ and ⇧ still reach it", () => {
    const screenKey = vi.fn();
    window.addEventListener("keydown", screenKey);
    const { result } = renderHook(() => useWindowDrag());
    act(() => void result.current(parts()));
    expect(topLayerOpen()).toBe(true);
    expect(press("z").defaultPrevented).toBe(true);
    expect(screenKey).not.toHaveBeenCalled();
    press("Alt");
    expect(screenKey).toHaveBeenCalledTimes(1);
    fire("pointerup");
    expect(topLayerOpen()).toBe(false);
    press("z");
    expect(screenKey).toHaveBeenCalledTimes(2);
    window.removeEventListener("keydown", screenKey);
  });

  it("a right-click opens nothing over a live drag; on a press that hasn't moved it takes over", () => {
    const menu = vi.fn();
    window.addEventListener("contextmenu", menu);
    const rightClick = () => act(() => void document.body.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const { result } = renderHook(() => useWindowDrag());
    const d = parts();
    act(() => void result.current(d));
    fire("pointermove");
    rightClick();
    expect(menu).not.toHaveBeenCalled();
    expect(d.cancel).not.toHaveBeenCalled();
    fire("pointerup");
    const still = parts();
    act(() => void result.current(still));
    rightClick(); // ctrl-click on a Mac: a press, then its menu
    expect(menu).toHaveBeenCalledTimes(1);
    expect(still.cancel).toHaveBeenCalledTimes(1);
    window.removeEventListener("contextmenu", menu);
  });

  describe("panning at the view's edge", () => {
    afterEach(() => void vi.unstubAllGlobals());
    /** one second of frames at `hz`, and how long `pan` was told had gone by */
    const second = (hz: number) => {
      let next: FrameRequestCallback | null = null;
      vi.stubGlobal("requestAnimationFrame", (f: FrameRequestCallback) => ((next = f), 1));
      vi.stubGlobal("cancelAnimationFrame", () => void (next = null));
      const t0 = performance.now();
      let s = 0;
      const d = { ...parts(), pan: (_: PointerEvent, dt: number) => ((s += dt), true) };
      const { result } = renderHook(() => useWindowDrag());
      act(() => void result.current(d));
      fire("pointermove");
      const run = () => {
        for (let i = 1; i <= hz; i++) next?.(t0 + (i * 1000) / hz);
      };
      run();
      const moves = d.move.mock.calls.length;
      fire("pointerup");
      expect(next).toBeNull(); // over: no more frames
      return { s, moves };
    };

    it("goes on while the mouse is still, as far in a second at 120 Hz as at 60", () => {
      const at60 = second(60);
      const at120 = second(120);
      expect(at60.moves).toBeGreaterThan(50);
      expect(at60.s).toBeCloseTo(1, 1);
      expect(at120.s).toBeCloseTo(at60.s, 1);
    });
  });
});

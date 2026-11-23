import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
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
});

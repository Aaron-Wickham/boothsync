import { fireEvent, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useStopKeys } from "./useStopKeys";

it("Space stops it, and only Space's own key-up is swallowed", () => {
  const stop = vi.fn();
  const h = renderHook(({ on }) => useStopKeys(on, stop), { initialProps: { on: true } });
  fireEvent.keyDown(window, { key: " ", code: "Space" });
  expect(stop).toHaveBeenCalledTimes(1);
  h.rerender({ on: false });
  expect(fireEvent.keyUp(window, { key: "a" })).toBe(true); // another key's is its own
  expect(fireEvent.keyUp(window, { key: " " })).toBe(false);
  expect(fireEvent.keyUp(window, { key: " " })).toBe(true); // once
});

it("the key-up of the Space that stopped it is swallowed after it has gone too, once", () => {
  const h = renderHook(() => useStopKeys(true, vi.fn()));
  fireEvent.keyDown(window, { key: " ", code: "Space" });
  h.unmount();
  expect(fireEvent.keyUp(window, { key: " " })).toBe(false);
  expect(fireEvent.keyUp(window, { key: " " })).toBe(true);
});

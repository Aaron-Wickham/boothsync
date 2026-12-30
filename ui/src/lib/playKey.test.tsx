import { fireEvent, render, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { usePlayKey } from "./playKey";

const space = (el: EventTarget, more = {}) => fireEvent.keyDown(el as Element, { key: " ", code: "Space", ...more });

it("plays from a button, a slider, a tick box and a menu item, and the button is not pressed", () => {
  const play = vi.fn();
  const inner = vi.fn();
  renderHook(() => usePlayKey(play));
  const r = render(
    <div onKeyDown={inner}>
      <button>Go</button>
      <input type="range" />
      <input type="checkbox" />
      <div role="menuitem" tabIndex={-1}>Open</div>
    </div>,
  );
  for (const el of r.container.querySelectorAll("button, input, [role]")) {
    expect(space(el)).toBe(false); // the browser does nothing more with it
    expect(fireEvent.keyUp(el, { key: " ", code: "Space" })).toBe(false);
  }
  expect(play).toHaveBeenCalledTimes(4);
  expect(inner).not.toHaveBeenCalled();
});

it.each(["<input>", '<input type="number">', '<input type="search">', "<textarea></textarea>"])("types in %s", (html) => {
  const play = vi.fn();
  renderHook(() => usePlayKey(play));
  const box = document.createElement("div");
  box.innerHTML = html;
  document.body.append(box);
  expect(space(box.firstElementChild!)).toBe(true);
  expect(fireEvent.keyUp(box.firstElementChild!, { key: " " })).toBe(true);
  expect(play).not.toHaveBeenCalled();
  box.remove();
});

it("holding it plays once, and ⌘Space is the Mac's", () => {
  const play = vi.fn();
  renderHook(() => usePlayKey(play));
  space(document.body);
  space(document.body, { repeat: true });
  expect(space(document.body, { metaKey: true })).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
});

it("the last one with something to play has it, then the one before", () => {
  const set = vi.fn();
  const sound = vi.fn();
  renderHook(() => usePlayKey(set));
  const over = renderHook(({ on }) => usePlayKey(on ? sound : null), { initialProps: { on: true } });
  space(document.body);
  over.rerender({ on: false });
  space(document.body);
  expect([sound, set].map((f) => f.mock.calls.length)).toEqual([1, 1]);
});

it("with nothing to play, Space is the browser's", () => {
  expect(space(document.body)).toBe(true);
});

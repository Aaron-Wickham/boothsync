import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { watchFocusRing } from "./focusRing";

let stop: () => void;
const ring = () => document.documentElement.hasAttribute("data-keys");
beforeEach(() => {
  document.body.innerHTML = "<button>One</button><button>Two</button>";
  stop = watchFocusRing();
});
afterEach(() => {
  stop();
  document.documentElement.removeAttribute("data-keys");
});
const [one, two] = [0, 1].map((n) => () => document.querySelectorAll("button")[n]);

it("a click leaves no ring, also when a shortcut follows it", () => {
  fireEvent.pointerDown(one());
  one().focus();
  for (const key of [" ", "s", "Escape", "ArrowRight"]) {
    fireEvent.keyDown(one(), { key });
    fireEvent.keyUp(one(), { key });
  }
  expect(ring()).toBe(false);
});

it("Tab shows it, until the next click", () => {
  fireEvent.keyDown(one(), { key: "Tab" });
  expect(ring()).toBe(true);
  fireEvent.pointerDown(two());
  expect(ring()).toBe(false);
});

it("⌘Tab to another app is no Tab", () => {
  fireEvent.keyDown(one(), { key: "Tab", metaKey: true });
  expect(ring()).toBe(false);
});

it("an arrow key that moves the focus shows it", () => {
  fireEvent.pointerDown(one());
  one().focus();
  fireEvent.keyDown(one(), { key: "ArrowDown" });
  two().focus();
  expect(ring()).toBe(true);
});

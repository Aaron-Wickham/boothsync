/** The bar along a recording (Sync): pressed, dragged, or moved by the keys. The bar is 100 px wide, the recording 200 s. */
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { TimeBar } from "./CheckPointStrip";

function Bar() {
  const [at, setAt] = useState(20);
  return <TimeBar value={at} durationS={200} label="Camera time" bigStep={10} onPick={setAt} />;
}
const bar = () => screen.getByRole("slider", { name: "Camera time" });

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 100, height: 20 } as DOMRect);
  render(<Bar />);
});

it("follows the pointer while it is held, and no further than its ends", () => {
  fireEvent.pointerDown(bar(), { clientX: 30, button: 0 });
  expect(bar()).toHaveAttribute("aria-valuenow", "60");
  fireEvent.pointerMove(window, { clientX: 45 });
  expect(bar()).toHaveAttribute("aria-valuenow", "90");
  fireEvent.pointerMove(window, { clientX: 400 });
  expect(bar()).toHaveAttribute("aria-valuenow", "200");
  fireEvent.pointerUp(window, { clientX: 400 });
  fireEvent.pointerMove(window, { clientX: 10 });
  expect(bar()).toHaveAttribute("aria-valuenow", "200");
});

it("Esc puts it back where it was", () => {
  fireEvent.pointerDown(bar(), { clientX: 30, button: 0 });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(bar()).toHaveAttribute("aria-valuenow", "20");
});

it("Home and End go to its ends", () => {
  fireEvent.keyDown(bar(), { key: "End" });
  expect(bar()).toHaveAttribute("aria-valuenow", "200");
  fireEvent.keyDown(bar(), { key: "Home" });
  expect(bar()).toHaveAttribute("aria-valuenow", "0");
});

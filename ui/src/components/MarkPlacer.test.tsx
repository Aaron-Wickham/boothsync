/** Placing the watermark by dragging it on the picture. */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { VideoView, Watermark } from "../api/types";
import { MarkPlacer } from "./MarkPlacer";

const mark: Watermark = { image: "logo", name: "logo.png", width: 200, height: 100, on: true, opacity: 100, places: { "1.78": { x: 0.5, y: 0.5, size: 0.2 } } };
const view = { shape: "1.78", made: { w: 1920, h: 1080 } } as unknown as VideoView;

it("another app coming to the front puts the mark back, and nothing is placed", () => {
  const onPlace = vi.fn();
  render(<MarkPlacer mark={mark} view={view} onPlace={onPlace} />);
  const box = screen.getByRole("group", { name: /^Watermark/ });
  fireEvent.pointerDown(box, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
  fireEvent.pointerMove(box, { clientX: 300, clientY: 150, pointerId: 1 });
  expect(box).toHaveAttribute("data-moving");
  fireEvent.blur(window);
  expect(box).not.toHaveAttribute("data-moving");
  fireEvent.pointerUp(box, { clientX: 300, clientY: 150, pointerId: 1 });
  expect(onPlace).not.toHaveBeenCalled();
});

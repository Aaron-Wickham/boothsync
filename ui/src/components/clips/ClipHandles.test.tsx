import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { quiet } from "../../test/quiet";
import ClipHandles from "./ClipHandles";

it("a zoom during a drag: the edge goes where the pointer is on the scale shown now", async () => {
  const onChange = vi.fn().mockResolvedValue(undefined);
  const beats = Array.from({ length: 201 }, (_, i) => i / 2);
  const at = (end: number) => (
    <ClipHandles view={{ start: 0, end }} widthPx={1000} span={{ start: 10, end: 40 }} beats={beats} downbeats={beats.filter((_, i) => i % 4 === 0)} drops={[]} onChange={onChange} onReveal={() => {}} />
  );
  const { rerender } = render(at(100));
  fireEvent.pointerDown(screen.getAllByRole("button")[0], { button: 0, pointerId: 1, clientX: 100 });
  rerender(at(50)); // 20 px a second now, not 10
  fireEvent.pointerMove(window, { pointerId: 1, clientX: 300 });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: 300 });
  expect(onChange).toHaveBeenCalledWith({ start: 15, end: 40 }, null);
  await quiet();
});

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useRowStop } from "./useRowStop";

function Row({ current }: { current?: string }) {
  const stop = useRowStop();
  return (
    <div {...stop}>
      {["a", "b", "c"].map((n) => (
        <button key={n} type="button" aria-current={n === current || undefined}>
          {n}
        </button>
      ))}
    </div>
  );
}
const stops = () => screen.getAllByRole("button").filter((b) => b.tabIndex === 0).map((b) => b.textContent);

it("a timeline row is one Tab stop: the current mark, else the first", () => {
  const { rerender } = render(<Row />);
  expect(stops()).toEqual(["a"]);
  rerender(<Row current="b" />);
  expect(stops()).toEqual(["b"]);
});

it(". and , step along the row, stop at its ends and never reach the screen's own shortcuts", () => {
  const onWindow = vi.fn();
  window.addEventListener("keydown", onWindow);
  render(<Row />);
  screen.getByText("a").focus();
  for (const [key, at] of [[".", "b"], [".", "c"], [".", "c"], [",", "b"]] as const) {
    fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toHaveTextContent(at);
  }
  expect(stops()).toEqual(["b"]);
  expect(onWindow).not.toHaveBeenCalled();
  window.removeEventListener("keydown", onWindow);
});

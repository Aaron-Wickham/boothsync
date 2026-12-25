import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { sliderToSpan, spanToSlider } from "../lib/timeline";
import Transport from "./Transport";

const MIN = 0.4, MAX = 2000;
const base = { playing: false, t: 0, duration: MAX, fps: { num: 30, den: 1 }, blocked: null, onRetryLoad: null, note: null, onToggle: () => {}, canZoom: true };

function Host({ rows }: { rows?: { onPos: (p: number) => void; onFit: () => void } }) {
  const [span, setSpan] = useState(MAX);
  return (
    <>
      <Transport {...base} zoomPos={spanToSlider(span, MIN, MAX)} visibleS={span} onZoomPos={(pos) => setSpan(sliderToSpan(pos, MIN, MAX))} onFit={() => setSpan(MAX)} rowZoom={rows ? { pos: 33, ...rows } : null} />
      <output data-testid="span">{span.toFixed(2)}</output>
      <button type="button" onClick={() => setSpan(57)}>
        pinch
      </button>
    </>
  );
}
const time = () => screen.getByRole("slider", { name: "Zoom in time" }) as HTMLInputElement;
const span = () => Number(screen.getByTestId("span").textContent);

describe("Transport zoom", () => {
  it("in time: Fit width shows the whole set, the slider runs from there to the closest zoom", () => {
    render(<Host />);
    expect(Number(time().value)).toBe(0);
    fireEvent.change(time(), { target: { value: "1000" } });
    expect(span()).toBeCloseTo(MIN, 2);
    fireEvent.change(time(), { target: { value: "500" } });
    expect(span()).toBeCloseTo(Math.sqrt(MIN * MAX), 0); // halfway feels halfway: the scale is logarithmic
    fireEvent.click(screen.getByRole("button", { name: "Fit width" }));
    expect(span()).toBe(MAX);
    expect(Number(time().value)).toBe(0);
  });

  it("the slider follows a zoom made elsewhere, and says the seconds in view", () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "pinch" }));
    expect(Number(time().value)).toBeCloseTo(spanToSlider(57, MIN, MAX), 3);
    expect(time()).toHaveAttribute("aria-valuetext", "57 seconds in view");
    expect(document.querySelector(".transport-zoom")).toHaveAttribute("data-visible-s", "57.0");
  });

  it("rows: Fit height and Row height, each its own control", () => {
    const rows = { onPos: vi.fn(), onFit: vi.fn() };
    render(<Host rows={rows} />);
    fireEvent.change(screen.getByRole("slider", { name: "Row height" }), { target: { value: "60" } });
    expect(rows.onPos).toHaveBeenCalledWith(60);
    fireEvent.click(screen.getByRole("button", { name: "Fit height" }));
    expect(rows.onFit).toHaveBeenCalledTimes(1);
    expect(span()).toBe(MAX);
  });

  it("a slider keeps its arrows to itself, and gives the focus back after a drag", () => {
    const outside = vi.fn();
    render(
      <div onKeyDown={outside}>
        <Host />
      </div>,
    );
    time().focus();
    fireEvent.keyDown(time(), { key: "ArrowRight" });
    expect(outside).not.toHaveBeenCalled();
    fireEvent.pointerUp(time());
    expect(time()).not.toHaveFocus();
  });
});

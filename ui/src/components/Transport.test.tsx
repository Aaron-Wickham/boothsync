import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { sliderToSpan, spanToSlider } from "../lib/timeline";
import Transport from "./Transport";

const MIN = 0.4, MAX = 2000;
const base = { playing: false, t: 0, duration: MAX, fps: { num: 30, den: 1 }, blocked: null, onRetryLoad: null, note: null, onToggle: () => {}, canZoom: true, onFollow: null };

/** A screen that only takes the old slider position, as the Timeline does today. */
function Host({ songS, onSpan }: { songS?: number; onSpan?: (s: number) => void }) {
  const [span, setSpan] = useState(MAX);
  return (
    <>
      <Transport {...base} zoomPos={spanToSlider(span, MIN, MAX)} visibleS={span} onZoomPos={(pos) => setSpan(sliderToSpan(pos, MIN, MAX))} onFit={() => setSpan(MAX)} songS={songS} onZoomSpan={onSpan} />
      <output data-testid="span">{span.toFixed(2)}</output>
      <button type="button" onClick={() => setSpan(57)}>
        pinch
      </button>
    </>
  );
}
const zoom = () => within(screen.getByRole("radiogroup", { name: "Zoom" }));
const span = () => Number(screen.getByTestId("span").textContent);

describe("Transport zoom", () => {
  it("is presets beside Fit, never a slider: Set, Song, 30 s, 10 s", () => {
    render(<Host songS={240} />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(zoom().getAllByRole("radio").map((r) => r.textContent)).toEqual(["Set", "Song", "30 s", "10 s"]);
    expect(zoom().getByRole("radio", { name: "Set" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Fit" })).toBeInTheDocument();
  });

  it("a preset shows that many seconds, through the old slider position alone", () => {
    render(<Host songS={240} />);
    fireEvent.click(zoom().getByRole("radio", { name: "30 s" }));
    expect(span()).toBeCloseTo(30, 1);
    expect(zoom().getByRole("radio", { name: "30 s" })).toBeChecked();
    fireEvent.click(zoom().getByRole("radio", { name: "10 s" }));
    expect(span()).toBeCloseTo(10, 1);
    fireEvent.click(zoom().getByRole("radio", { name: "Song" }));
    expect(span()).toBeCloseTo(240, 0);
    fireEvent.click(zoom().getByRole("radio", { name: "Set" }));
    expect(span()).toBe(MAX);
  });

  it("a zoom in between lights no preset; the seconds in view are on the row", () => {
    render(<Host />);
    expect(zoom().queryByRole("radio", { name: "Song" })).toBeNull(); // no song length given: no Song preset
    fireEvent.click(screen.getByRole("button", { name: "pinch" }));
    expect(zoom().queryByRole("radio", { checked: true })).toBeNull();
    expect(document.querySelector(".zoom-presets")).toHaveAttribute("data-visible-s", "57.0");
  });

  it("with onZoomSpan the preset is one call", () => {
    const onSpan = vi.fn();
    render(<Host onSpan={onSpan} />);
    fireEvent.click(zoom().getByRole("radio", { name: "10 s" }));
    expect(onSpan).toHaveBeenCalledWith(10);
    expect(span()).toBe(MAX);
  });
});

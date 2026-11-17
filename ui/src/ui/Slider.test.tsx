import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Slider } from "./Slider";

const base = { label: "Strength", value: 40, min: 0, max: 100, step: 5, onChange: () => {} };

describe("Slider", () => {
  it("is a labelled range", () => {
    render(<Slider {...base} />);
    expect(screen.getByRole("slider", { name: "Strength" })).toBeInTheDocument();
  });
  it("Enter and pointer up call onCommit", async () => {
    const onCommit = vi.fn();
    render(<Slider {...base} onCommit={onCommit} />);
    const s = screen.getByRole("slider", { name: "Strength" });
    s.focus();
    await userEvent.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(s);
    expect(onCommit).toHaveBeenCalledTimes(2);
  });
  it("shows the number input only with withNumber", () => {
    const { rerender } = render(<Slider {...base} />);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    rerender(<Slider {...base} withNumber />);
    expect(screen.getByRole("spinbutton", { name: "Strength value" })).toHaveValue(40);
  });
});

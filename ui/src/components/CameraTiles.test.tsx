import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Camera } from "../api/types";
import { CameraTiles } from "./CameraTiles";

const cam = (id: string, label: string) => ({ id, label, role: "other", recordings: [] }) as unknown as Camera;
const CAMS = [cam("c1", "GOPRO 1"), cam("c2", "GOPRO 2"), cam("c3", "A very long camera name for the balcony")];

describe("CameraTiles", () => {
  it("a radiogroup of tiles named by the camera; arrow keys pick the next one that can be picked", () => {
    const on = vi.fn();
    render(<CameraTiles label="Room camera" projectId="p1" cameras={CAMS} options={[{ id: "c1" }, { id: "c2", disabled: true, title: "No sound" }, { id: "c3" }]} value="c1" onChange={on} />);
    const group = screen.getByRole("radiogroup", { name: "Room camera" });
    expect(group).toBeInTheDocument();
    const one = screen.getByRole("radio", { name: "GOPRO 1" });
    expect(one).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "GOPRO 2" })).toBeDisabled();
    // the whole name is there: never cut off
    expect(screen.getByRole("radio", { name: "A very long camera name for the balcony" })).toHaveTextContent("A very long camera name for the balcony");
    fireEvent.keyDown(one, { key: "ArrowRight" });
    expect(on).toHaveBeenLastCalledWith("c3");
    fireEvent.click(screen.getByRole("radio", { name: "A very long camera name for the balcony" }));
    expect(on).toHaveBeenLastCalledWith("c3");
  });
});

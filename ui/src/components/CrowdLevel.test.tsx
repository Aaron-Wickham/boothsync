import { describe, expect, it } from "vitest";
import { crowdDb, crowdNote } from "./CrowdLevel";

describe("crowd level words", () => {
  it("presets, custom and off", () => {
    expect(crowdDb("off", -20)).toBeNull();
    expect(crowdDb("low", -20)).toBe(-18);
    expect(crowdDb("custom", -20)).toBe(-20);
    expect(crowdNote("off", -20)).toBe("Only the master during the music.");
    expect(crowdNote("high", -20)).toBe("6 dB under the master.");
    expect(crowdNote("custom", -20)).toBe("Custom · 20 dB under the master.");
    expect(crowdNote("custom", 0)).toBe("Custom · Level with the master.");
  });
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { CrowdLevelControl } from "./CrowdLevel";

describe("CrowdLevelControl", () => {
  it("the slider shows the preset's level; moving it sends custom once it rests; a preset is sent as is", () => {
    vi.useFakeTimers();
    const on = vi.fn();
    render(<CrowdLevelControl label="Crowd" level="medium" customDb={-15} onChange={on} />);
    const s = screen.getByRole("slider", { name: "Crowd, exact level" });
    expect(s).toHaveValue("-12");
    fireEvent.change(s, { target: { value: "-20" } });
    fireEvent.change(s, { target: { value: "-21" } });
    expect(screen.getByText("-21 dB")).toBeInTheDocument();
    expect(on).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(400));
    expect(on).toHaveBeenCalledTimes(1);
    expect(on).toHaveBeenCalledWith("custom", -21);
    fireEvent.click(screen.getByRole("radio", { name: "High" }));
    expect(on).toHaveBeenLastCalledWith("high");
    vi.useRealTimers();
  });
});

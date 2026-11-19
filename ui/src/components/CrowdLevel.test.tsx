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

import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { CrowdLevelControl } from "./CrowdLevel";

describe("CrowdLevelControl", () => {
  it("Off / Low / Medium / High, no slider; a preset is sent as is", () => {
    const on = vi.fn();
    render(<CrowdLevelControl label="Crowd" level="medium" customDb={-15} onChange={on} />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Low", "Medium", "High"]);
    expect(screen.getByRole("radio", { name: "Medium" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "High" }));
    expect(on).toHaveBeenLastCalledWith("high");
  });

  it("a level saved earlier shows as its own option, checked; picking a preset leaves it", () => {
    const on = vi.fn();
    render(<CrowdLevelControl label="Crowd" level="custom" customDb={-9} onChange={on} />);
    const saved = screen.getByRole("radio", { name: "−9 dB" });
    expect(saved).toBeChecked();
    expect(saved).toHaveAttribute("title", "9 dB under the master, saved earlier");
    fireEvent.click(screen.getByRole("radio", { name: "Low" }));
    expect(on).toHaveBeenLastCalledWith("low");
  });
});

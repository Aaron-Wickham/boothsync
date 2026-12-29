import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { NextStepButton, NextStepSlot } from "./NextStep";

function Bar({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <NextStepSlot.Provider value={slot}>
      <header ref={setSlot} data-testid="bar" />
      <main>{children}</main>
    </NextStepSlot.Provider>
  );
}

describe("NextStepButton", () => {
  it("shows in the app bar, white when it is the way forward", () => {
    const go = vi.fn();
    render(<Bar><NextStepButton name="Cuts" primary onClick={go} /></Bar>);
    const btn = screen.getByRole("button", { name: "Next: Cuts" });
    expect(screen.getByTestId("bar")).toContainElement(btn);
    expect(btn).toHaveClass("primary");
    fireEvent.click(btn);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it("off: never white, and says why", () => {
    render(<Bar><NextStepButton name="Motion" primary disabled reason="Make your cuts first" onClick={() => {}} /></Bar>);
    const btn = screen.getByRole("button", { name: "Next: Motion" });
    expect(btn).toBeDisabled();
    expect(btn).not.toHaveClass("primary");
    expect(btn).toHaveAccessibleDescription("Make your cuts first");
    // said on the screen, not only to a screen reader or on hover
    expect(screen.getByText("Make your cuts first")).not.toHaveClass("sr-only");
  });
});

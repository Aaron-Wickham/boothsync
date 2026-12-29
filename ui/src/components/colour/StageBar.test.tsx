import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it } from "vitest";
import type { ColourStage } from "../../lib/useColourStage";
import { StageBar } from "./Stage";

it("Warn on clipping is a switch that says whether it is on", () => {
  function Bar() {
    const [warn, setWarn] = useState(false);
    return <StageBar stage={{ showing: "after", setCompare: () => {}, warn, setWarn } as unknown as ColourStage} />;
  }
  render(<Bar />);
  const warn = screen.getByRole("switch", { name: "Warn on clipping" });
  expect(warn).not.toBeChecked();
  fireEvent.click(warn);
  expect(warn).toBeChecked();
});

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { NumberBox } from "./NumberBox";

it("a press on the unit goes to the number, and the unit is not part of its name", () => {
  render(<NumberBox unit="%" aria-label="Strength" defaultValue="50" />);
  const field = screen.getByRole("textbox", { name: "Strength" });
  fireEvent.pointerDown(screen.getByText("%"));
  expect(field).toHaveFocus();
  expect(field).toHaveValue("50");
});

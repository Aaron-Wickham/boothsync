import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Field } from "./Field";

describe("Field", () => {
  it("labels the control", () => {
    render(<Field label="Name">{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}</Field>);
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });
  it("announces the error and links it by aria-describedby", () => {
    render(<Field label="Name" hint="Shown on exports" error="Required">{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}</Field>);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Required");
    expect(alert).toHaveClass("field-error");
    const input = screen.getByLabelText("Name");
    expect(input.getAttribute("aria-describedby")).toContain(alert.id);
    expect(input.getAttribute("aria-describedby")).toContain(screen.getByText("Shown on exports").id);
  });
  it("has no describedBy without hint or error", () => {
    render(<Field label="Name">{({ id, describedBy }) => <input id={id} aria-describedby={describedBy} />}</Field>);
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-describedby");
  });
});

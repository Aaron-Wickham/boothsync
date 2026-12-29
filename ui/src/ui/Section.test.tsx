import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { Section } from "./index";

afterEach(() => localStorage.clear());

describe("Section", () => {
  it("is a region named by its title, with its action beside it", () => {
    render(<Section title="Pace" action={<button type="button">Reset</button>}>Body</Section>);
    expect(screen.getByRole("region", { name: "Pace" })).toHaveTextContent("Body");
    expect(screen.getByRole("heading", { level: 3, name: "Pace" })).toHaveClass("t-heading");
    expect(screen.getByRole("button", { name: "Reset" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pace" })).toBeNull();
  });

  it("folds, and is remembered under its key", async () => {
    const ui = <Section title="Fine-tune" collapsible storageKey="boothsync:test-fold">Body</Section>;
    const { unmount } = render(ui);
    expect(screen.getByText("Body")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Fine-tune", expanded: true }));
    expect(screen.getByText("Body")).not.toBeVisible();
    unmount();
    render(ui);
    expect(screen.getByRole("button", { name: "Fine-tune" })).toHaveAttribute("aria-expanded", "false");
  });

  it("a kept fold never hides a section that cannot be opened", () => {
    localStorage.setItem("boothsync:test-fold", "false");
    render(<Section title="Pace" storageKey="boothsync:test-fold">Body</Section>);
    expect(screen.getByText("Body")).toBeVisible();
  });

  it("a click on a section held open neither folds it nor is remembered", async () => {
    const ui = (hold: boolean) => <Section title="Fine-tune" collapsible storageKey="boothsync:test-fold" hold={hold}>Body</Section>;
    const { rerender } = render(ui(true));
    await userEvent.click(screen.getByRole("button", { name: "Fine-tune" }));
    expect(localStorage.getItem("boothsync:test-fold")).toBeNull();
    rerender(ui(false));
    expect(screen.getByText("Body")).toBeVisible();
  });
});

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Row } from "./index";

describe("Row", () => {
  it("puts a label beside its control, and names an input", () => {
    const { container } = render(<Row label="Artist" aligned htmlFor="a"><input id="a" /></Row>);
    expect(screen.getByRole("textbox", { name: "Artist" })).toBeInTheDocument();
    expect(container.firstChild).toHaveClass("ui-row", "aligned");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("with onClick the row is one button; its own action stays separate", async () => {
    const open = vi.fn();
    const reset = vi.fn();
    render(<Row label="Zoom" dot onClick={open} action={<button type="button" onClick={reset}>Reset</button>}>Gentle</Row>);
    await userEvent.click(screen.getByRole("button", { name: "Zoom Changed Gentle" }));
    expect(open).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("can be off, and can be the one showing", () => {
    render(<><Row label="Off" disabled onClick={() => {}} /><Row label="Here" current onClick={() => {}} /></>);
    expect(screen.getByRole("button", { name: "Off" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Here" })).toHaveAttribute("aria-current", "true");
  });
});

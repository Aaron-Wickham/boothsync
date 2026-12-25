import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button, IconButton } from "./Button";

describe("Button", () => {
  it("renders btn plus variant and size classes, type=button", () => {
    render(<Button variant="primary" size="lg">Go</Button>);
    const b = screen.getByRole("button", { name: "Go" });
    expect(b).toHaveClass("btn", "primary", "lg");
    expect(b).toHaveAttribute("type", "button");
  });
  it("busy disables it and shows busyLabel", () => {
    render(<Button busy busyLabel="Working…">Go</Button>);
    const b = screen.getByRole("button", { name: "Working…" });
    expect(b).toBeDisabled();
  });
});

describe("IconButton", () => {
  it("is named by label", () => {
    render(<IconButton label="Close">x</IconButton>);
    const b = screen.getByRole("button", { name: "Close" });
    expect(b).toHaveClass("btn", "ghost", "icon-btn");
    expect(b).toHaveAttribute("title", "Close");
  });
});

it("turned off while it works, then on again: the keyboard's focus comes back to it", () => {
  const { rerender } = render(<Button>Add</Button>);
  const b = screen.getByRole("button");
  b.focus();
  rerender(<Button busy>Add</Button>);
  b.blur(); // what a browser does to a focused button that is disabled
  rerender(<Button>Add</Button>);
  expect(b).toHaveFocus();
});

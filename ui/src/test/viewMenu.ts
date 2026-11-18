import { act, fireEvent, screen } from "@testing-library/react";

/** Turn a View ▾ item (Suggested drops, Beat warnings) on or off, then close the menu. */
export function toggleView(name: RegExp | string) {
  if (!screen.queryByRole("menu", { name: "View" })) fireEvent.click(screen.getByRole("button", { name: "View options" }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

/** Whether a View ▾ item is on (opens the menu, reads it, closes it). */
export function viewIsOn(name: RegExp | string): boolean {
  fireEvent.click(screen.getByRole("button", { name: "View options" }));
  const on = screen.getByRole("menuitem", { name }).getAttribute("aria-current") === "true";
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  return on;
}

import { fireEvent, screen } from "@testing-library/react";

/** Turn a view chip (Suggested drops, Beat warnings) on or off. */
export function toggleView(name: RegExp | string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

/** Whether a view chip is on. */
export function viewIsOn(name: RegExp | string): boolean {
  return screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true";
}

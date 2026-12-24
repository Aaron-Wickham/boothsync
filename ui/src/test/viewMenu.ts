import { fireEvent, screen, within } from "@testing-library/react";

/** The transport's View menu, opened if it isn't yet. */
export function openView() {
  if (!screen.queryByRole("dialog", { name: "View" })) fireEvent.click(screen.getByRole("button", { name: "View" }));
  return within(screen.getByRole("dialog", { name: "View" }));
}
const closeView = () => fireEvent.click(screen.getByRole("button", { name: "View" }));

/** Turns a switch in the View menu on or off, and puts the menu away. */
export function toggleView(name: RegExp | string) {
  fireEvent.click(openView().getByRole("switch", { name }));
  closeView();
}

/** Whether a switch in the View menu is on. */
export function viewIsOn(name: RegExp | string): boolean {
  const on = openView().getByRole("switch", { name }).getAttribute("aria-checked") === "true";
  closeView();
  return on;
}

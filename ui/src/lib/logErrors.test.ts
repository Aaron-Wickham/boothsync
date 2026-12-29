import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { logErrors } from "./logErrors";

const log = vi.spyOn(console, "error");
let stop = () => {};
beforeEach(() => {
  log.mockReset().mockImplementation(() => {});
  stop = logErrors();
});
afterEach(() => stop());

it("writes an error nothing caught to the console, with the screen it was on", () => {
  const boom = new Error("boom");
  window.dispatchEvent(new ErrorEvent("error", { error: boom, message: "boom" }));
  expect(log).toHaveBeenCalledWith(expect.stringContaining(window.location.pathname), boom);
});

it("and a promise nothing waited for", () => {
  const boom = new Error("late");
  window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: boom }));
  expect(log).toHaveBeenCalledWith(expect.stringContaining("promise"), boom);
});

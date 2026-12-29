import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { CrashBoundary, ownPath, StoppedPage } from "./Crash";

function Broken(): never {
  throw new Error("Cannot read properties of null (reading 'start')");
}

const go = { assign: vi.fn(), reload: vi.fn() };
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("location", { ...window.location, origin: "http://localhost:3000", ...go });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  go.assign.mockClear();
  go.reload.mockClear();
  delete window.boothsync;
});

it("a screen that breaks says so, and offers a way on", async () => {
  const user = userEvent.setup();
  render(<CrashBoundary where="Drops"><Broken /></CrashBoundary>);
  expect(screen.getByRole("alert")).toHaveTextContent("This screen stopped working");
  expect(screen.getByRole("alert")).toHaveTextContent("Your project and recordings are safe.");
  await user.click(screen.getByRole("button", { name: "Reload" }));
  expect(go.reload).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "Back to projects" }));
  expect(go.assign).toHaveBeenCalledWith("/");
});

it("keeps the raw error under Details, with the version, to copy", async () => {
  const user = userEvent.setup();
  window.boothsync = { isApp: true, version: async () => "1.0.3" } as unknown as typeof window.boothsync;
  render(<CrashBoundary where="Drops"><Broken /></CrashBoundary>);
  expect(await screen.findByText(/BoothSync 1\.0\.3/)).not.toBeVisible();
  await user.click(screen.getByText("Details"));
  await user.click(screen.getByRole("button", { name: "Copy details" }));
  expect(await navigator.clipboard.readText()).toBe("Drops: Cannot read properties of null (reading 'start')\nBoothSync 1.0.3");
  expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
});

it("tries again somewhere else, and not before", () => {
  const { rerender } = render(<CrashBoundary resetKey="/p/a/drops"><Broken /></CrashBoundary>);
  rerender(<CrashBoundary resetKey="/p/a/drops"><p>Fine</p></CrashBoundary>);
  expect(screen.queryByText("Fine")).toBeNull();
  rerender(<CrashBoundary resetKey="/p/a/cuts"><p>Fine</p></CrashBoundary>);
  expect(screen.getByText("Fine")).toBeInTheDocument();
});

const stopped = (from: string) =>
  render(<MemoryRouter initialEntries={[`/stopped?${new URLSearchParams({ from, why: "The window closed by itself (crashed, 5)" })}`]}><StoppedPage /></MemoryRouter>);

it("a window whose page died reloads where it was", async () => {
  stopped("/p/a/clips?x=1");
  expect(screen.getByRole("heading")).toHaveTextContent("BoothSync stopped working");
  await userEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(go.assign).toHaveBeenCalledWith("/p/a/clips?x=1");
});

it("the app's Settings window has no projects to go back to", () => {
  window.boothsync = { isApp: true, version: async () => "1.0.3" } as unknown as typeof window.boothsync;
  stopped("/settings");
  expect(screen.queryByRole("button", { name: "Back to projects" })).toBeNull();
});

it("only ever reloads an address of its own", () => {
  expect(ownPath("/p/a/cuts")).toBe("/p/a/cuts");
  for (const bad of [null, "https://example.com/", "//example.com/x", "/\\example.com", "/stopped?from=/"]) expect(ownPath(bad)).toBe("/");
});

it("a screen that broke is written to the console with its name, the error and where in the screen it was", () => {
  const boom = new Error("Cannot read x");
  const Broken = () => {
    throw boom;
  };
  render(
    <CrashBoundary where="Drops">
      <Broken />
    </CrashBoundary>,
  );
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Drops"), boom, expect.stringContaining("Broken"));
});

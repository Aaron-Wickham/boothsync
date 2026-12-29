import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

const live = vi.hoisted(() => ({ trouble: null as string | null, tell: () => {}, retry: vi.fn() }));
vi.mock("../lib/liveColour", async (orig) => ({
  ...(await orig<typeof import("../lib/liveColour")>()),
  colourTrouble: () => live.trouble,
  onColourTrouble: (tell: () => void) => ((live.tell = tell), () => {}),
  retryColours: live.retry,
}));
import { ColourNotice } from "./Notices";

const now = (trouble: string | null) => act(() => ((live.trouble = trouble), live.tell()));
beforeEach(() => void (live.trouble = null));

it("a color that didn't load is said on any step, with Try again, and goes once it is there", async () => {
  render(<ColourNotice onColour={false} />);
  expect(screen.queryByRole("status")).toBeNull();
  now("table");
  expect(screen.getByRole("status")).toHaveTextContent("Couldn't load the color of the picture.");
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(live.retry).toHaveBeenCalled();
  now(null);
  expect(screen.queryByRole("status")).toBeNull();
});

it("a Mac that can't draw it says so, once: the Color step's panel has its own line", () => {
  const { rerender } = render(<ColourNotice onColour={false} />);
  now("chip");
  expect(screen.getByRole("status")).toHaveTextContent("This Mac can't show the color here. The video you save still has it.");
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ColourNotice onColour />);
  expect(screen.queryByRole("status")).toBeNull();
  now("detail");
  expect(screen.getByRole("status")).toHaveTextContent("This Mac can't show Detail here. The video you save still has it.");
});

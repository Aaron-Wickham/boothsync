import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return { ...actual, api: { health: vi.fn(), listProjects: vi.fn() }, subscribe: vi.fn(() => () => {}) };
});

import App from "../App";

const open = () =>
  render(
    <MemoryRouter initialEntries={["/_design"]}>
      <App />
    </MemoryRouter>,
  );

const SECTIONS = [
  "Logo", "Button", "IconButton", "Field", "Segmented", "Switch", "ChoiceTiles", "Labels fit", "MenuButton", "ContextMenu", "Popover",
  "Dialog", "Toast", "Notice", "Type", "Badge", "Progress", "Skeleton", "EmptyState", "KeyHint", "Panel", "Rows", "Tile", "StatusDot", "Disclosure",
  "PageHeader", "NextStepStrip", "Ladder", "StepTrail", "InfoTip", "Tour", "Tokens",
];

describe("/_design showcase", () => {
  it("shows the heading and one section per primitive", async () => {
    open();
    expect(await screen.findByRole("heading", { level: 1, name: "Design system" })).toBeInTheDocument();
    for (const s of SECTIONS) expect(screen.getByRole("heading", { level: 2, name: s })).toBeInTheDocument();
  });

  it("has live controls for the primitives", async () => {
    open();
    await screen.findByRole("heading", { level: 1, name: "Design system" });
    expect(screen.getAllByRole("button").length).toBeGreaterThan(10);
    expect(screen.getAllByRole("radiogroup").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("switch").length).toBeGreaterThan(0);
    // sliders only as the Slider itself, for continuous amounts; no number spinners anywhere (DESIGN §9, Calm screens)
    expect(screen.getAllByRole("slider").map((s) => s.getAttribute("aria-label"))).toEqual(["Amount", "Zoom in time", "Disabled amount"]);
    expect(screen.queryAllByRole("spinbutton")).toHaveLength(0);
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("img", { name: /boothsync/i }).length).toBeGreaterThanOrEqual(2);
  });

  it("tiles are a radiogroup with nothing lit until one is chosen", async () => {
    open();
    const tiles = await screen.findByRole("radiogroup", { name: "Tile choice" });
    expect(within(tiles).queryByRole("radio", { checked: true })).toBeNull();
    await userEvent.click(within(tiles).getByRole("radio", { name: "Decks" }));
    expect(within(tiles).getByRole("radio", { name: "Decks" })).toBeChecked();
    // arrows move and choose; a tile that is off is skipped
    await userEvent.keyboard("{ArrowLeft}");
    expect(within(tiles).getByRole("radio", { name: "Wide" })).toBeChecked();
    expect(within(tiles).getByRole("radio", { name: "Disabled" })).toBeDisabled();
  });

  it("the 240 px fit sample holds the app's longest labels, each a .btn that cannot shrink or wrap", async () => {
    open();
    const fit = await screen.findByTestId("fit-240");
    const labels = within(fit).getAllByRole("button").map((b) => b.textContent);
    expect(labels).toContain("Use these settings for new projects");
    for (const b of within(fit).getAllByRole("button")) expect(b).toHaveClass("btn");
    expect(within(fit).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Set", "Song", "30 s", "10 s"]);
  });

  it("lists tokens read from tokens.css", async () => {
    open();
    const table = await screen.findByRole("table", { name: "Tokens" });
    const accent = within(table).getByRole("cell", { name: "--accent" }).closest("tr")!;
    expect(within(accent).getByRole("cell", { name: "#F2F2F0" })).toBeInTheDocument();
  });

  it("does not open the tour on its own; Replay opens it", async () => {
    open();
    await screen.findByRole("heading", { level: 1, name: "Design system" });
    expect(screen.queryByRole("dialog", { name: "Tour step one" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Replay tour" }));
    expect(await screen.findByRole("dialog", { name: "Tour step one" })).toBeInTheDocument();
  });
});

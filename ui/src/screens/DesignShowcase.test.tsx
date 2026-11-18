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
  "Logo", "Button", "IconButton", "Field", "Segmented", "Switch", "Slider", "MenuButton", "ContextMenu", "Popover",
  "Dialog", "Toast", "Notice", "Badge", "Progress", "Skeleton", "EmptyState", "KeyHint", "Panel", "Disclosure",
  "Tabs", "NextStepStrip", "Ladder", "StepTrail", "InfoTip", "Tour", "Tokens",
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
    expect(screen.getAllByRole("slider").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(1);
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("img", { name: /multicut/i }).length).toBeGreaterThanOrEqual(2);
  });

  it("lists tokens read from tokens.css", async () => {
    open();
    const table = await screen.findByRole("table", { name: "Tokens" });
    expect(within(table).getByRole("cell", { name: "--accent" })).toBeInTheDocument();
    expect(within(table).getByRole("cell", { name: "#FFB23E" })).toBeInTheDocument();
  });

  it("does not open the tour on its own; Replay opens it", async () => {
    open();
    await screen.findByRole("heading", { level: 1, name: "Design system" });
    expect(screen.queryByRole("dialog", { name: "Tour step one" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Replay tour" }));
    expect(await screen.findByRole("dialog", { name: "Tour step one" })).toBeInTheDocument();
  });
});

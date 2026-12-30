import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Rows, Section } from "./index";

afterEach(() => localStorage.clear());

const row = (name: string) => screen.getByRole("button", { name });
const Sample = ({ storageKey, hold }: { storageKey?: string; hold?: boolean }) => (
  <Rows first="Video" storageKey={storageKey}>
    <Section title="Video" value="YouTube 4K">Tiles</Section>
    <Section title="Loudness" value="Off" action={<button type="button">Hear</button>} reset={<button type="button">Reset loudness</button>} hold={hold}>
      Levels
      <Section title="Inside">Plain</Section>
    </Section>
    <Section title="Look" lazy>Pictures</Section>
  </Rows>
);

describe("Rows", () => {
  it("each section is a row: its title names it, its value describes it, and the first is open", () => {
    render(<Sample />);
    expect(row("Video")).toHaveAttribute("aria-expanded", "true");
    expect(row("Video")).toHaveAccessibleDescription("YouTube 4K");
    expect(row("Loudness")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("heading", { level: 3, name: "Loudness" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Loudness" })).toHaveTextContent("Off");
  });

  it("opens one at a time, and a second press closes it", async () => {
    render(<Sample />);
    await userEvent.click(row("Loudness"));
    expect(screen.getByText("Tiles")).not.toBeVisible();
    expect(screen.getByText("Levels")).toBeVisible();
    await userEvent.click(row("Loudness"));
    expect(screen.getByText("Levels")).not.toBeVisible();
  });

  it("shows the action while open, the reset always, and neither opens the row", async () => {
    render(<Sample />);
    expect(screen.queryByRole("button", { name: "Hear" })).toBeNull();
    await userEvent.click(row("Reset loudness"));
    expect(row("Loudness")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(row("Loudness"));
    expect(row("Hear")).toBeVisible();
  });

  it("a section inside an open row is a plain one", async () => {
    render(<Sample />);
    await userEvent.click(row("Loudness"));
    expect(screen.getByText("Plain")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Inside" })).toBeNull();
  });

  it("makes a lazy row's content only while it is open", async () => {
    render(<Sample />);
    expect(screen.queryByText("Pictures")).toBeNull();
    await userEvent.click(row("Look"));
    expect(screen.getByText("Pictures")).toBeVisible();
  });

  it("holds a row open while it needs an answer", async () => {
    render(<Sample hold />);
    expect(screen.getByText("Levels")).toBeVisible();
    await userEvent.click(row("Loudness"));
    expect(screen.getByText("Levels")).toBeVisible();
  });

  it("remembers the open row, and that all were closed", async () => {
    const { unmount } = render(<Sample storageKey="boothsync:test-rows" />);
    await userEvent.click(row("Look"));
    unmount();
    const again = render(<Sample storageKey="boothsync:test-rows" />);
    expect(row("Look")).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(row("Look"));
    again.unmount();
    render(<Sample storageKey="boothsync:test-rows" />);
    expect(row("Video")).toHaveAttribute("aria-expanded", "false");
    expect(row("Look")).toHaveAttribute("aria-expanded", "false");
  });

  it("can be opened from outside", async () => {
    const onOpen = vi.fn();
    render(
      <Rows open="B" onOpen={onOpen}>
        <Section title="Same name" id="A">one</Section>
        <Section title="Same name" id="B">two</Section>
      </Rows>,
    );
    expect(screen.getByText("two")).toBeVisible();
    await userEvent.click(screen.getAllByRole("button", { name: "Same name" })[0]);
    expect(onOpen).toHaveBeenCalledWith("A");
  });
});

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Switch } from "./Switch";

function Demo() {
  const [on, setOn] = useState(false);
  return <Switch label="Motion" checked={on} onChange={() => setOn(!on)} />;
}

describe("Switch", () => {
  it("click toggles aria-checked", async () => {
    render(<Demo />);
    const s = screen.getByRole("switch", { name: "Motion" });
    expect(s).toHaveAttribute("aria-checked", "false");
    await userEvent.click(s);
    expect(s).toHaveAttribute("aria-checked", "true");
  });
});

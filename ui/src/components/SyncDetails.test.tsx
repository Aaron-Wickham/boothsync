import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { project } from "../test/fixtures";
import SyncDetails from "./SyncDetails";

it("a camera BoothSync lined up closer by itself says so once, on its own line", () => {
  const closer = { code: "lined_up_closer", short: "Lined up closer, cuts unchanged", detail: "Moved by 11 ms to sit closer to the music.", level: "info", ref_recording_id: null } as const;
  render(<SyncDetails project={project()} reasons={[closer]} checked={false} decided rows={[["Spots checked", "84 of 88"]]} />);
  const line = screen.getByText("Lined up closer, cuts unchanged");
  expect(line).toHaveClass("t-caption");
  expect(line).toHaveAttribute("title", "Moved by 11 ms to sit closer to the music.");
  expect(screen.getByText("84 of 88 spots agree")).toBeInTheDocument();
});

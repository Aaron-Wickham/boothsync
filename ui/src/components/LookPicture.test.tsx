import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { LookPicture } from "./LookPicture";

it("a look's picture that can't be loaded says so; the next one is tried", () => {
  const { container, rerender } = render(<LookPicture src="/a.jpg" />);
  fireEvent.error(container.querySelector("img")!);
  expect(screen.getByText("No picture")).toBeInTheDocument();
  rerender(<LookPicture src="/b.jpg" />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/b.jpg");
});

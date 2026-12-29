/** The setup every test runs in: what React warns about is caught (setup.ts fails the test it happens in). */
import { render } from "@testing-library/react";
import { expect, it } from "vitest";

it.fails("a component React warns about fails its test", () => {
  render(<ul>{["a", "a"].map((k) => <li key={k} />)}</ul>);
});

it("one it has nothing to say about does not", () => {
  render(<ul>{["a", "b"].map((k) => <li key={k} />)}</ul>);
  expect(document.querySelectorAll("li")).toHaveLength(2);
});

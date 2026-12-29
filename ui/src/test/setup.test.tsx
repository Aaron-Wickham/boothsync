/** The setup every test runs in: what React warns about is caught (setup.ts fails the test it happens in). */
import { render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { expect, it } from "vitest";
import { quiet } from "./quiet";

it.fails("a component React warns about fails its test", () => {
  render(<ul>{["a", "a"].map((k) => <li key={k} />)}</ul>);
});

/** Draws the answer once `ask` has one. */
function Asks({ ask }: { ask: Promise<string> }) {
  const [said, setSaid] = useState("");
  useEffect(() => void ask.then(setSaid), [ask]);
  return <p>{said}</p>;
}

it.fails("an answer drawn after the test stopped waiting fails it", async () => {
  render(<Asks ask={Promise.resolve("late")} />);
  await Promise.resolve();
  await Promise.resolve();
});

it("one it waited for does not", async () => {
  render(<Asks ask={Promise.resolve("in time")} />);
  await quiet();
  expect(document.querySelector("p")).toHaveTextContent("in time");
});

it("one it has nothing to say about does not", () => {
  render(<ul>{["a", "b"].map((k) => <li key={k} />)}</ul>);
  expect(document.querySelectorAll("li")).toHaveLength(2);
});

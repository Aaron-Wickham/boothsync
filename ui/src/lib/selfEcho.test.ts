// @vitest-environment node
import { expect, it } from "vitest";
import { createEchoGate } from "./selfEcho";

function gate() {
  let t = 0;
  const g = createEchoGate(1000, () => t);
  return { g, tick: (ms: number) => void (t += ms) };
}

it("an event with no request of ours behind it is someone else's", () => {
  expect(gate().g.isOwn()).toBe(false);
});

it("one request accounts for one event, whether the event beats the answer or follows it", () => {
  const a = gate();
  a.g.sent();
  expect(a.g.isOwn()).toBe(true); // the event came first
  a.g.settled(true);
  expect(a.g.isOwn()).toBe(false); // a second event is another change

  const b = gate();
  b.g.sent();
  b.g.settled(true);
  b.tick(200);
  expect(b.g.isOwn()).toBe(true);
  expect(b.g.isOwn()).toBe(false);
});

it("a request the engine refused owes no event", () => {
  const { g } = gate();
  g.sent();
  g.settled(false);
  expect(g.isOwn()).toBe(false);
});

it("credit lapses: a late event is not ours", () => {
  const { g, tick } = gate();
  g.sent();
  g.settled(true);
  tick(1001);
  expect(g.isOwn()).toBe(false);
});

it("lapsed credit doesn't pile onto the next request", () => {
  const { g, tick } = gate();
  g.sent();
  g.settled(true); // its event never came
  tick(5000);
  g.sent();
  g.settled(true);
  expect(g.isOwn()).toBe(true);
  expect(g.isOwn()).toBe(false);
});

it("two requests in a row account for two events", () => {
  const { g } = gate();
  g.sent();
  g.sent();
  g.settled(true);
  g.settled(true);
  expect(g.isOwn()).toBe(true);
  expect(g.isOwn()).toBe(true);
  expect(g.isOwn()).toBe(false);
});

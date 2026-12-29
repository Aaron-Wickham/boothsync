// @vitest-environment node
import { expect, it } from "vitest";
import { clipOfPath, stepOfPath } from "./timelineStep";

it("a clip address with a stray % is read as typed, never an error", () => {
  expect(clipOfPath("/p/p1/clips/50%")).toBe("50%");
  expect(stepOfPath("/p/p1/clips/50%")).toBe("clips");
  expect(clipOfPath("/p/p1/clips/a%20b")).toBe("a b");
});

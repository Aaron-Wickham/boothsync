import { describe, expect, it } from "vitest";
import { stepEdge } from "./EditLane";

const grid = { beats: [0, 1, 2, 3, 4, 5, 6].map((t) => ({ t })) } as Parameters<typeof stepEdge>[0];

describe("stepEdge (a focused cut edge and ← →)", () => {
  it("moves to the next beat either way, for a start edge as for an end edge", () => {
    expect(stepEdge(grid, 3, 1, 0, 6)).toBe(4);
    expect(stepEdge(grid, 3, -1, 0, 6)).toBe(2);
  });
  it("keeps a beat on each side: it stops before the neighbour's edge", () => {
    expect(stepEdge(grid, 5, 1, 0, 6)).toBeNull();
    expect(stepEdge(grid, 1, -1, 0, 6)).toBeNull();
  });
});

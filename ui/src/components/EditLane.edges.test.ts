// @vitest-environment node
import { describe, expect, it } from "vitest";
import { snapEdge, stepEdge } from "./EditLane";

const grid = { beats: [0, 1, 2, 3, 4, 5, 6].map((t) => ({ t })) } as Parameters<typeof stepEdge>[0];

describe("stepEdge (a focused cut edge and ← →)", () => {
  it("moves to the next beat either way, for a start edge as for an end edge", () => {
    expect(stepEdge(grid, 3, 1, 0, 6)).toBe(4);
    expect(stepEdge(grid, 3, -1, 0, 6)).toBe(2);
  });
  it("keeps two beats on each side, the shortest cut the engine takes", () => {
    expect(stepEdge(grid, 4, 1, 0, 6)).toBeNull();
    expect(stepEdge(grid, 2, -1, 0, 6)).toBeNull();
    expect(snapEdge(grid, 6, 0, 6)).toBe(4);
    expect(snapEdge(grid, 0, 0, 6)).toBe(2);
    expect(snapEdge(grid, 2, 0, 3)).toBeNull(); // three beats: no room for two cuts
  });
});

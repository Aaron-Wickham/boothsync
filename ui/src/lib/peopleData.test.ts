// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PeopleBox } from "../api/types";
import { followPath } from "./framing";
import { readPeople } from "./peopleData";

const box = (x: number, h = 0.6): PeopleBox => ({ x, w: h / 3, h, conf: 0.9 });

describe("readPeople", () => {
  it("keeps the engine's track", () => {
    const track = [[0.4, 0.3, 0.4, 0.6, 0.2, 0.6] as [number, number, number, number, number, number]];
    expect(readPeople({ rate: 4, lag: 0.11, samples: [[box(0.4)]], track })).toEqual({ rate: 4, lag: 0.11, samples: [[box(0.4)]], track });
  });

  it("follows the DJ from an older engine's answer, which has no track", () => {
    // the DJ walks past a smaller friend
    const samples = Array.from({ length: 41 }, (_, i) => [box(0.5, 0.3), box(0.3 + i * 0.01)]);
    const p = readPeople({ rate: 4, samples })!;
    expect(p.untracked).toBe(true);
    expect(p.track[0]![0]).toBeCloseTo(0.3);
    expect(p.track[40]![0]).toBeCloseTo(0.7);
    const path = followPath(p.track, p.rate, 0, 10, 0.5, 1920, 1080, () => 1);
    expect(path[path.length - 1][1]).toBeGreaterThan(0.6);
  });

  it("has nobody where an older engine saw nobody, and nothing without samples", () => {
    expect(readPeople({ rate: 4, samples: [[], []] })!.track).toEqual([null, null]);
    expect(readPeople({ rate: 4 })).toBeNull();
    expect(readPeople(null)).toBeNull();
  });
});

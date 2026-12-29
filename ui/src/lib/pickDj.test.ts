// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PeopleBox } from "../api/types";
import frames from "./pickDj.frames.json";
import { headsOf, whoAt } from "./pickDj";

/**
 * 21 real moments of a set with two people overlapping, and where someone would click on each of them (read off the
 * picture by eye): `person` is who is really there, `engine` who the engine picks. engine/tests/test_dj_track.py
 * holds the same file.
 */
const boxes = (people: (number | null)[][]) =>
  people.map(([x, y, w, h, fx, fy]) => ({ x, y, w, h, fx, fy, conf: 1 }) as PeopleBox);
const clicks = frames.flatMap((f) => f.clicks.map((c) => ({ ...c, name: f.name, people: boxes(f.people), at: { x: c.at[0], y: c.at[1] } })));

describe("who a click is on", () => {
  it("agrees with the engine", () => {
    for (const c of clicks) expect(whoAt(c.people, c.at)[0], `${c.name} ${c.at.x},${c.at.y}`).toBe(c.engine);
  });

  it("gets the person clicked, or asks and has them among the two, and seldom asks", () => {
    const missed = clicks.filter((c) => !whoAt(c.people, c.at).includes(c.person));
    expect(missed.map((c) => c.name)).toEqual([]);
    expect(clicks.filter((c) => whoAt(c.people, c.at).length > 1).length).toBeLessThan(clicks.length / 4);
  });

  it("is sure of a head the app sends, however close the other person is", () => {
    for (const f of frames) {
      const people = boxes(f.people);
      headsOf(people).forEach((at, i) => expect(whoAt(people, at)[0], f.name).toBe(i));
    }
  });

  it("is nobody away from everyone", () => {
    expect(whoAt(boxes([[0.2, 0.5, 0.1, 0.4, null, null]]), { x: 0.6, y: 0.5 })).toEqual([]);
    expect(whoAt([], { x: 0.6, y: 0.5 })).toEqual([]);
  });
});

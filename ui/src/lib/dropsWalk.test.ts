import { describe, expect, it } from "vitest";
import { analysisData, drop } from "../test/analysisFixtures";
import {
  readWalk,
  saveWalk,
  WALK_KEY,
  defaultTab,
  dropsProgress,
  dropsTodo,
  dropStatus,
  foundList,
  maybeList,
  maybePosition,
  nextIndex,
  nextUnconfirmed,
  openSuggestions,
  suggestionList,
  unsureChip,
} from "./dropsWalk";

const data = (drops: ReturnType<typeof drop>[], missed = 0) =>
  analysisData({ drops: drops.map((d, i) => ({ ...d, id: `d${i + 1}` })), missed: Array.from({ length: missed }, (_, i) => ({ t: 100 + i * 50, bar: 46 + i, song_id: "s1" })) });

describe("dropsWalk", () => {
  it("dropsProgress counts found, confirmed, maybes (checked ones included), maybes left and missed moments", () => {
    const a = data(
      [
        drop(100, { confirmed: true }),
        drop(200),
        drop(300, { visible: false }),
        drop(400, { visible: false, dismissed: true }),
        drop(500, { visible: true, promoted: true, confirmed: true }),
      ],
      2,
    );
    expect(dropsProgress(a)).toEqual({ found: 3, confirmed: 2, maybe: 3, maybeLeft: 1, missed: 2, done: false });
  });

  it("done: every found drop answered; the suggestions are optional (an empty set is done)", () => {
    expect(dropsProgress(data([drop(100, { confirmed: true }), drop(300, { visible: false, dismissed: true })])).done).toBe(true);
    expect(dropsProgress(data([drop(100, { confirmed: true }), drop(300, { visible: false })])).done).toBe(true);
    expect(dropsProgress(data([drop(100)])).done).toBe(false);
    expect(dropsProgress(data([])).done).toBe(true);
  });

  it("dropsTodo counts the drops waiting for a yes or no, nothing else", () => {
    expect(dropsTodo(dropsProgress(data([drop(100), drop(200, { confirmed: true }), drop(300, { visible: false })])))).toBe(1);
  });

  it("suggestions: possible drops nobody said no to, ones a track's file passed over too; most likely first", () => {
    const a = data([
      drop(100, { visible: false, score: 0.2 }),
      drop(200, { visible: false, score: 0.9 }),
      drop(300, { visible: false, dismissed: true }), // the user said no
      drop(400, { visible: false, dismissed: true, from_file: true, score: 0.5 }), // the track's file passed it over
      drop(500, { visible: true }),
    ]);
    expect(suggestionList(a).map((d) => d.t)).toEqual([200, 400, 100]);
  });

  it("one list for the panel's walk and the transport's chip (audit U12): the suggestions, then the bass jumps none sits on", () => {
    const a = { ...data([drop(100, { visible: false, score: 0.9 }), drop(300, { visible: false, dismissed: true }), drop(500, { visible: true })]), missed: [{ t: 100.5 }, { t: 700 }] } as ReturnType<typeof data>;
    // the dismissed guess and the visible drop are not offered; the jump at 100.5 s is the suggestion at 100 s
    expect(openSuggestions(a).map((x) => [x.t, x.drop ? "drop" : "jump"])).toEqual([[100, "drop"], [700, "jump"]]);
  });

  it("a view without missed moments counts none", () => {
    const a = data([drop(100)]);
    delete (a as Partial<typeof a>).missed;
    expect(dropsProgress(a).missed).toBe(0);
  });

  it("foundList: the visible drops in time order", () => {
    const a = data([drop(300), drop(100), drop(200, { visible: false })]);
    expect(foundList(a).map((d) => d.t)).toEqual([100, 300]);
  });

  it("maybeList: possible drops not dismissed, strongest first (confidence, then kind, then time)", () => {
    const a = data([
      drop(100, { visible: false, confidence: "low", kind: "full" }),
      drop(200, { visible: false, confidence: "medium", kind: "kick_only" }),
      drop(300, { visible: false, confidence: "medium", kind: "full" }),
      drop(400, { visible: false, confidence: "high", kind: "bass_only" }),
      drop(500, { visible: false, confidence: "medium", kind: "full" }),
      drop(600, { visible: false, confidence: "high", kind: "full", dismissed: true }),
      drop(700),
    ]);
    expect(maybeList(a).map((d) => d.t)).toEqual([400, 300, 500, 200, 100]);
  });

  it("nextIndex wraps both ways; -1 on an empty list", () => {
    expect(nextIndex([1, 2, 3], 2, 1)).toBe(0);
    expect(nextIndex([1, 2, 3], 0, -1)).toBe(2);
    expect(nextIndex([1, 2, 3], 1, 1)).toBe(2);
    expect(nextIndex([], 0, 1)).toBe(-1);
  });

  it("nextUnconfirmed: the next unconfirmed drop after i, wrapping, never i itself", () => {
    const list = [drop(100), drop(200, { confirmed: true }), drop(300), drop(400, { confirmed: true })];
    expect(nextUnconfirmed(list, 0)).toBe(2);
    expect(nextUnconfirmed(list, 2)).toBe(0);
    expect(nextUnconfirmed(list, 1)).toBe(2);
    expect(nextUnconfirmed([drop(100), drop(200, { confirmed: true })], 0)).toBe(-1);
  });

  it("maybePosition: the checked ones count first, so the number moves on as you check", () => {
    expect(maybePosition({ maybe: 25, maybeLeft: 22 }, 0)).toBe(4);
    expect(maybePosition({ maybe: 25, maybeLeft: 22 }, 2)).toBe(6);
  });

  it("status of a found drop: Confirmed, Needs a listen (unsure), else Found", () => {
    expect(dropStatus(drop(100, { confirmed: true, beat_unsure: true }))).toBe("Confirmed");
    expect(dropStatus(drop(100, { beat_unsure: true }))).toBe("Needs a listen");
    expect(dropStatus(drop(100, { timed: false }))).toBe("Needs a listen");
    expect(dropStatus(drop(100, { phase_contested: true }))).toBe("Needs a listen");
    expect(dropStatus(drop(100, { off_downbeat: true }))).toBe("Needs a listen");
    expect(dropStatus(drop(100))).toBe("Found");
  });

  it("the first reason chip: the unclear beat first, then the guessed timing; none once confirmed", () => {
    expect(unsureChip(drop(100, { beat_unsure: true, timed: false }))).toBe("Not sure: the beat is unclear just before it");
    expect(unsureChip(drop(100, { timed: false }))).toBe("Not sure: BoothSync's timing is a guess");
    expect(unsureChip(drop(100))).toBeNull();
    expect(unsureChip(drop(100, { timed: false, confirmed: true }))).toBeNull();
  });

  it("defaultTab: Found while anything is unconfirmed, else Maybe while any is left, else Missed one?", () => {
    expect(defaultTab(dropsProgress(data([drop(100), drop(300, { visible: false })])))).toBe("found");
    expect(defaultTab(dropsProgress(data([drop(100, { confirmed: true }), drop(300, { visible: false })])))).toBe("maybe");
    expect(defaultTab(dropsProgress(data([drop(100, { confirmed: true })])))).toBe("missed");
  });
});


describe("the Drops review's place (feature 34)", () => {
  it("is kept per project and read back; a broken value reads as none", () => {
    localStorage.clear();
    saveWalk("p9", { at: 810, sug: 600, answered: [{ t: 600, label: "Added" }], skipped: true, dropsOpen: false, unlikely: true });
    expect(readWalk("p9")).toEqual({ at: 810, sug: 600, answered: [{ t: 600, label: "Added" }], skipped: true, dropsOpen: false, unlikely: true });
    expect(readWalk("other")).toBeNull();
    localStorage.setItem(WALK_KEY + "p9", JSON.stringify({ at: "x", answered: [{ t: 1, label: "Maybe" }] }));
    expect(readWalk("p9")).toEqual({ at: null, sug: null, answered: [], skipped: false, dropsOpen: false, unlikely: false });
  });
});

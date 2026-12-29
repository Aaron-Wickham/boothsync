// @vitest-environment node
import { describe, expect, it } from "vitest";
import { alignmentDetail, alignmentLine, heardText, intensityWord, shapeWord, songKeyTitle } from "./musicWords";

describe("music in words", () => {
  it("a drop's shape and size as words", () => {
    expect([shapeWord("return"), shapeWord("roll"), shapeWord("break"), shapeWord(undefined)]).toEqual(["Bass returns", "Kick roll", "Break", null]);
    expect([0.1, 0.3, 0.6, 0.9].map(intensityWord)).toEqual(["gentle", "medium", "big", "huge"]);
    expect(intensityWord(null)).toBeNull();
  });

  it("a song's key: Camelot first, its name and an unclear one said in the title", () => {
    expect(songKeyTitle({ key: "8A", key_name: "A minor", key_confidence: 0.8 })).toBe("8A · A minor");
    expect(songKeyTitle({ key: "8A", key_name: "A minor", key_confidence: 0.2 })).toBe("8A · A minor · unclear");
    expect(songKeyTitle({ key: null })).toBeNull();
  });

  it("a DJ history's times, how sure, in one line; the detail for the title", () => {
    expect(alignmentLine({ format: "cue", offset_s: 0, confidence: "high", anchors: 4, spread_s: 0.4, timed: true })).toBe("From CUE sheet · times sure");
    expect(alignmentLine({ format: "serato_csv", offset_s: 0, confidence: "low", anchors: 0, spread_s: null, timed: true })).toBe("From Serato · times a guess");
    expect(alignmentLine({ format: "traktor_nml", offset_s: 0, confidence: "low", anchors: 0, spread_s: null, timed: false })).toBe("From Traktor · order only");
    expect(alignmentDetail({ format: "cue", offset_s: 0, confidence: "high", anchors: 1, spread_s: 0.4, timed: true })).toBe("1 track placed in the set agree, within a second.");
  });

  it("where a track is heard", () => {
    expect(heardText([[5, 280], [3725, 3800]])).toBe("Heard 0:05–4:40, 1:02:05–1:03:20");
    expect(heardText([])).toBeNull();
  });
});

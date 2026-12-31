// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { LocateLeft } from "../api/types";
import { rec } from "../test/fixtures";
import { locateSaid, musicOfflineText, pickedFolder, recGone } from "./missing";

const left = (over: Partial<LocateLeft> = {}): LocateLeft => ({ rec_id: "r1", file: "A.MP4", why: "not_there", ...over });
const hit = (file: string) => ({ rec_id: "r1", was: `/x/${file}`, now: `/y/${file}` });
const line = (l: LocateLeft, paths = ["/Volumes/T7/Sets"]) => locateSaid({ found: [], left: [l] }, paths).line;

describe("what Locate says", () => {
  it("what was found is a toast: the file, or how many", () => {
    expect(locateSaid({ found: [hit("A.MP4")], left: [] }, ["/y"])).toEqual({ toast: "Found A.MP4", line: null });
    expect(locateSaid({ found: [hit("A.MP4"), hit("B.MP4")], left: [] }, ["/y"])).toEqual({ toast: "Found 2 files", line: null });
    expect(locateSaid({ found: [hit("A.MP4")], left: [left()] }, ["/y"])).toEqual({ toast: "Found 1 of 2 files", line: null });
    expect(locateSaid({ found: [], left: [] }, ["/y"])).toEqual({ toast: null, line: null });
  });

  it("what wasn't is a line, with the folder looked in", () => {
    expect(line(left())).toEqual({ text: "It isn't in Sets.", refused: false });
    expect(locateSaid({ found: [], left: [left(), left({ file: "B.MP4" })] }, ["/Volumes/T7/Sets/"]).line).toEqual({ text: "None of them are in Sets.", refused: false });
  });

  it("a file that isn't the one is refused, and why", () => {
    expect(line(left({ why: "different", length_s: 60, was_s: 3600 }))).toMatchObject({ refused: true, text: expect.stringMatching(/^That's a different recording: .+, not .+\.$/) });
    expect(line(left({ why: "different" }))!.text).toBe("That's a different recording.");
    // the same length in words tells nobody anything
    expect(line(left({ why: "different", length_s: 60, was_s: 60.1 }))!.text).toBe("That's a different recording.");
    expect(line(left({ why: "two_fit" }))!.text).toBe("Two files there could be A.MP4. Choose the file itself.");
    expect(line(left({ why: "in_use", by: "GOPRO 2" }))!.text).toBe("That file is already GOPRO 2's.");
    expect(line(left({ why: "in_use", by: null }))!.text).toBe("That file is already the music's.");
    expect(line(left({ why: "beside", file: "VID_10_001.insv" }))!.text).toBe("Put VID_10_001.insv in the folder of the camera's other file.");
  });

  it("the folder is the picked one, or the one the picked file is in; a dot in its name is not an ending", () => {
    expect(pickedFolder(["/Volumes/T7/Sets/A.MP4"], [left()])).toBe("Sets");
    expect(pickedFolder(["/Volumes/T7/Sets 12.10"], [left()])).toBe("Sets 12.10");
    expect(pickedFolder(["/"], [left()])).toBe("/");
  });
});

describe("why it can't be read", () => {
  it("a recording is gone only when its drive is there; an engine that doesn't say reads as a drive away", () => {
    expect(recGone(rec("r1", { offline: true, missing: ["/x/a"] }))).toBe(true);
    expect(recGone(rec("r1", { offline: true, missing: ["/x/a"], drive_away: true }))).toBe(false);
    expect(recGone(rec("r1", { offline: true }))).toBe(false);
  });
  it("the music", () => {
    expect(musicOfflineText({ master_offline: true })).toBe("The music was moved or deleted.");
    expect(musicOfflineText({ master_offline: true, master_drive_away: true })).toBe("The music is offline. Connect its drive.");
  });
});

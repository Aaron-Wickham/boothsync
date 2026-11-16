import { describe, expect, it } from "vitest";
import { normalizePath } from "./path";

describe("normalizePath", () => {
  it.each([
    ["  /Volumes/T7/Sets/#012/Cam 1  ", "/Volumes/T7/Sets/#012/Cam 1"],
    ["'/Volumes/T7/Sets/#012/Cam 1'", "/Volumes/T7/Sets/#012/Cam 1"],
    ['"/Volumes/T7/Sets/#012/Cam 1"', "/Volumes/T7/Sets/#012/Cam 1"],
    ["/Volumes/T7/Sets/\\#012/Cam\\ 1", "/Volumes/T7/Sets/#012/Cam 1"],
    ["file:///Volumes/T7/Sets/%23012/Cam%201", "/Volumes/T7/Sets/#012/Cam 1"],
    ["/Volumes/T7/plain", "/Volumes/T7/plain"],
  ])("%s", (input, out) => expect(normalizePath(input)).toBe(out));
});

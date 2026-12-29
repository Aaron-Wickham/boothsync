// @vitest-environment node
import { describe, expect, it } from "vitest";
import { normalizePath, projectFolder, projectFolderName } from "./path";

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

describe("projectFolderName (same rule as the engine's store.folder_name)", () => {
  it("keeps ordinary names and replaces path characters", () => {
    expect(projectFolderName("#013 Panorama Bar")).toBe("#013 Panorama Bar");
    expect(projectFolderName(" AC/DC: live? ")).toBe("AC-DC- live-");
    expect(projectFolderName("..hidden..")).toBe("hidden");
    expect(projectFolderName("///")).toBe("---");
    expect(projectFolderName("   ")).toBe("");
    expect(projectFolderName("..")).toBe("");
  });

  it("joins the location and the name", () => {
    expect(projectFolder("/Volumes/T7/Sets", "Friday set")).toBe("/Volumes/T7/Sets/Friday set");
    expect(projectFolder("/Volumes/T7/Sets/", "a/b")).toBe("/Volumes/T7/Sets/a-b");
    expect(projectFolder("/Volumes/T7", "  ")).toBeNull();
  });
});

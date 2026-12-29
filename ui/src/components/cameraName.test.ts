// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cameraNameFromPaths, isDefaultCameraName } from "./cameraName";

describe("cameraNameFromPaths", () => {
  it("a folder gives its own name", () => {
    expect(cameraNameFromPaths(["/Volumes/T7/SET 014/GOPRO 2"])).toBe("GOPRO 2");
  });
  it("a file gives the folder it is kept in, past the card's own folders", () => {
    expect(cameraNameFromPaths(["/Volumes/T7/SET 014/GOPRO 2/DCIM/100GOPRO/GX010021.MP4"])).toBe("GOPRO 2");
    expect(cameraNameFromPaths(["/Volumes/T7/SET 014/Decks/A001.mov", "/Volumes/T7/SET 014/Decks/A002.mov"])).toBe("Decks");
  });
  it("no name from a place: a bare volume, the Desktop, nothing at all", () => {
    expect(cameraNameFromPaths(["/Volumes/T7"])).toBeNull();
    expect(cameraNameFromPaths(["/Users/me/Desktop/GX010021.MP4"])).toBeNull();
    expect(cameraNameFromPaths(["/Volumes/CARD/DCIM/100GOPRO/GX010021.MP4"])).toBeNull();
    expect(cameraNameFromPaths([])).toBeNull();
  });
  it("a folder's long name is cut where a typed one stops", () => {
    expect(cameraNameFromPaths([`/Volumes/T7/SET 014/${"x".repeat(200)}`])).toHaveLength(120);
  });
  it("only the engine's own name gives way", () => {
    expect(isDefaultCameraName("Cam 3")).toBe(true);
    expect(isDefaultCameraName("Stage left")).toBe(false);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";
import { comesTo, fieldNumber, madeOf, qualityOf, setCodec, setQuality, setSize, setSound, videoWord } from "./videoRecipe";
import { MADE, RECIPE } from "../test/videoFixtures";

describe("changing what a video is made as", () => {
  it("ProRes and uncompressed sound go in a MOV; back to H.264 it is an MP4 with AAC again", () => {
    const pro = setCodec(RECIPE, "prores");
    expect(pro).toMatchObject({ codec: "prores", container: "mov", sound: "pcm24", mbps: null, max_mbps: null, fit_gb: null });
    expect(setCodec(pro, "h264")).toMatchObject({ codec: "h264", container: "mp4", sound: "aac" });
    expect(setSound(RECIPE, "pcm16")).toMatchObject({ sound: "pcm16", container: "mov" });
  });

  it("trying uncompressed sound and going back to AAC leaves an MP4", () => {
    expect(setSound(setSound(RECIPE, "pcm24"), "aac")).toEqual(RECIPE);
    expect(setSound(setSound(RECIPE, "pcm24"), "none").container).toBe("mp4");
    expect(setSound({ ...RECIPE, container: "mov" }, "none").container).toBe("mov"); // picked, not brought by the sound
    expect(setSound(setCodec(RECIPE, "prores"), "aac").container).toBe("mov");
  });

  it("a number typed in a field reads as it was typed, to two decimals", () => {
    expect([1.25, 45, 0.5, 7.504].map(fieldNumber)).toEqual(["1.25", "45", "0.5", "7.5"]);
  });

  it("no sound stays no sound in another format", () => {
    expect(setCodec({ ...RECIPE, sound: "none" }, "prores").sound).toBe("none");
  });

  it("a level is H.264's: another format or size goes back to Auto, so it can't be too low", () => {
    expect(setCodec({ ...RECIPE, level: "4.0" }, "hevc").level).toBe("auto");
    expect(setSize({ ...RECIPE, level: "4.0" }, "2160", MADE).level).toBe("auto");
  });

  it("a size of your own starts at what it makes now; a named one drops the numbers", () => {
    const own = setSize(RECIPE, "custom", MADE);
    expect(own).toMatchObject({ size: "custom", width: 3840, height: 2160 });
    expect(setSize(own, "1080", MADE)).toMatchObject({ size: "1080", width: null, height: null });
  });

  it("one way of saying the quality at a time, starting where it is", () => {
    expect(qualityOf(RECIPE)).toBe("auto");
    const rate = setQuality(RECIPE, "rate", MADE, 15.23e9);
    expect(rate).toMatchObject({ mbps: 45, max_mbps: 68, fit_gb: null, old_times: null });
    expect(qualityOf(rate)).toBe("rate");
    const fit = setQuality(rate, "size", MADE, 15.23e9);
    expect(fit).toMatchObject({ fit_gb: 15.2, mbps: null, max_mbps: null });
    expect(qualityOf(fit)).toBe("size");
    expect(setQuality(fit, "auto", MADE, 0)).toMatchObject({ fit_gb: null, mbps: null });
    expect(setQuality(RECIPE, "size", MADE, 3e6).fit_gb).toBe(0.01); // never nothing
  });

  it("a project from before keeps its rate until something else is picked", () => {
    expect(qualityOf({ ...RECIPE, old_times: 1.8 })).toBe("before");
    expect(setQuality({ ...RECIPE, old_times: 1.8 }, "auto", MADE, 0).old_times).toBeNull();
  });
});

describe("saying it", () => {
  it("what is made, what it comes to, and what the button saves", () => {
    expect(madeOf(MADE)).toBe("3840 × 2160 · 29.97 · H.264 · 45 Mbps · MP4");
    expect(madeOf({ ...MADE, codec: "prores", prores: "hq", container: "mov" })).toBe("3840 × 2160 · 29.97 · ProRes 422 HQ · MOV");
    expect(comesTo({ bytes: 15.2e9, render_s: 1500 })).toBe("About 15 GB, 25 min to save");
    expect([videoWord(RECIPE), videoWord({ ...RECIPE, container: "mov" }), videoWord({ ...RECIPE, codec: "prores" })]).toEqual(["MP4", "MOV", "ProRes"]);
  });
});

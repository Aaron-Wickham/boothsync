// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MediaInfo, Recording } from "../api/types";
import { cam, media, project, rec } from "../test/fixtures";
import { colourText, fpsLabel, isUrgent, recordingWarnings, resLabel, soundText, specShort, warningsFor } from "./mediaWarnings";

const m = (over: Partial<MediaInfo>) => ({ ...media("/Volumes/T7/Sets/012/GX010044.MP4"), ...over });
const one = (over: Partial<MediaInfo>, recOver = {}) => rec("r1", { media: [m(over)], ...recOver });
const P = project(); // 3840x2160 @ 29.97
const texts = (r = one({})) => warningsFor(cam("Cam 2", [r]), P);

describe("warningsFor", () => {
  it("is empty for footage that matches the project", () => {
    expect(texts()).toEqual([]);
  });

  it("warns when fps differs from the project", () => {
    const w = texts(one({ fps: { num: 60000, den: 1001 } }));
    expect(w).toEqual([{ level: "warn", text: "Filmed at 59.94 frames a second. It will be matched to the project's 29.97.", recId: "r1" }]);
  });

  it("warns on variable fps", () => {
    const w = texts(one({ variable_fps: true }));
    expect(w[0]).toMatchObject({ level: "warn", text: "The frame rate changes in this file. It will be evened out." });
  });

  it("warns on an unconfirmed guess at log, with the confirm action", () => {
    const w = texts(one({ color_profile: "gp_log", color_confidence: 0.72 }));
    expect(w).toEqual([
      { level: "warn", text: "Looks flat and gray, like log footage. Is it?", recId: "r1", action: "confirm-color" },
    ]);
  });

  it("does not ask at 80% or more, or once the user has said (Details shows what they chose)", () => {
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.8 }))).toEqual([]);
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.5 }, { color_override: "gp_log" }))).toEqual([]);
    expect(texts(one({ color_profile: "dlog_m", color_confidence: 0.5 }, { color_override: "standard" }))).toEqual([]);
    expect(texts(one({ color_profile: "hdr_hlg", color_confidence: 0.5 }))).toEqual([]);
  });

  it("warns when resolution is below the project's", () => {
    const w = texts(one({ width: 1920, height: 1080 }));
    expect(w[0]).toMatchObject({ level: "warn", text: "1920×1080 is below the project's 3840×2160. It will be scaled up." });
  });

  it.each(["8:7", "4:3"])("notes a centre crop for %s", (aspect_label) => {
    expect(texts(one({ aspect_label }))).toEqual([{ level: "info", text: "Cropped to 16:9 in the full set.", recId: "r1" }]);
  });

  it("errors when there is no audio", () => {
    expect(texts(one({ has_audio: false }))).toEqual([{ level: "error", text: "No sound. Line it up by hand.", recId: "r1" }]);
  });

  it("errors when offline, naming the folder", () => {
    expect(texts(one({}, { offline: true }))[0]).toEqual({
      level: "error",
      text: "Offline. Connect the drive with /Volumes/T7/Sets/012.",
      action: "locate",
      recId: "r1",
    });
  });

  it("a file gone from a drive that is there was moved or deleted, the first one named; a drive that is away is offline", () => {
    const files = ["/Volumes/T7/a/GX010044.MP4", "/Volumes/T7/a/GX020044.MP4"];
    const said = (over: Partial<Recording>) => texts(one({}, { offline: true, files, ...over }))[0].text;
    expect(said({ missing: [files[1]] })).toBe("GX020044.MP4 was moved or deleted.");
    expect(said({ missing: files })).toBe("GX010044.MP4 and 1 more were moved or deleted.");
    expect(said({ missing: files, drive_away: true })).toBe("Offline. Connect the drive with /Volumes/T7/a.");
  });

  it("passes Recording.warnings through as warnings", () => {
    const w = texts(one({}, { warnings: ["Chapter 3 missing between GX020044 and GX040044."] }));
    expect(w).toEqual([{ level: "warn", text: "Chapter 3 missing between GX020044 and GX040044.", recId: "r1" }]);
  });

  it("warns when chapters disagree", () => {
    const r = rec("r1", { media: [m({}), m({ width: 1920, height: 1080 })] });
    expect(texts(r).map((w) => w.text)).toContain("Chapters differ in resolution or frame rate. Showing the first chapter.");
  });

  it("orders errors, then warnings, then info, per recording", () => {
    const r = one({ has_audio: false, aspect_label: "8:7", fps: { num: 60000, den: 1001 } });
    expect(recordingWarnings(r, P).map((w) => w.level)).toEqual(["error", "warn", "info"]);
  });

  it("tags each warning with its recording", () => {
    const c = cam("Cam 1", [one({ has_audio: false }), rec("r2", { media: [m({ aspect_label: "4:3" })] })]);
    expect(warningsFor(c, P).map((w) => w.recId)).toEqual(["r1", "r2"]);
  });
});

describe("a camera's facts", () => {
  it("the row's short line: size and length, its recordings added up", () => {
    expect(specShort([{ ...one({ width: 5312, height: 2988 }), duration_s: 1987.285 }])).toBe("5.3K, 33:07");
    expect(specShort([{ ...one({ width: 3840, height: 2160 }), duration_s: 100 }, { ...one({}), duration_s: 20 }])).toBe("4K, 2:00");
    expect(specShort([{ ...one({ width: 1920, height: 1080 }), duration_s: 3725 }])).toBe("1080p, 1:02:05");
    expect(specShort([rec("r1", { media: [], duration_s: 60 })])).toBe("1:00");
  });

  it("says whether it is log, and which one: the file's own word, then BoothSync's, then the user's over both", () => {
    const say = (over: Partial<MediaInfo>, set: Partial<Recording> = {}) => {
      const r = { ...one(over), ...set };
      return colourText(r, r.media[0]);
    };
    expect(say({})).toBe("Standard");
    expect(say({ log_profile: "S-Log3" })).toBe("Log (S-Log3)");
    expect(say({ log_profile: "Log" })).toBe("Log");
    expect(say({ color_profile: "gp_log", color_confidence: 1, is_gopro: true })).toBe("Log (GP-Log)");
    expect(say({ color_profile: "gp_log", color_confidence: 0.72, is_gopro: true })).toBe("Probably log (GP-Log)");
    expect(say({ color_profile: "gp_log", color_confidence: 0.72, is_gopro: false })).toBe("Probably log (GP-Log)");
    expect(say({ color_profile: "log", color_confidence: 0.6 })).toBe("Probably log");
    expect(say({}, { color_override: "dlog_m" })).toBe("Log (D-Log M)");
    expect(say({ color_profile: "hdr_hlg" })).toBe("HDR (HLG)");
    expect(say({ color_profile: "unknown" })).toBe("Not known");
    expect(say({ log_profile: "S-Log3" }, { color_override: "standard" })).toBe("Standard");
  });

  it("names the camera's sound by its channels, and copes with a project from before they were kept", () => {
    const say = (over: Partial<MediaInfo>) => soundText(one(over).media[0]);
    expect([say({ audio_channels: 1 }), say({ audio_channels: 2 }), say({ audio_channels: 4 }), say({}), say({ has_audio: false })]).toEqual(["Mono", "Stereo", "4 channels", "Yes", "None"]);
  });

  it("only what the DJ must act on is urgent", () => {
    const r = one({ has_audio: false, aspect_label: "8:7", fps: { num: 60000, den: 1001 } });
    expect(recordingWarnings(r, P).filter(isUrgent).map((w) => w.text)).toEqual(["No sound. Line it up by hand."]);
  });

  it("frame rates lose their trailing zeros", () => expect(fpsLabel({ num: 24000, den: 1001 })).toBe("23.976"));
});

describe("sizes and frame rates", () => {
  it("names 8K footage 8K", () => {
    expect(resLabel({ width: 7680, height: 4320 })).toBe("8K");
    expect(resLabel({ width: 8192, height: 4320 })).toBe("8K");
    expect(resLabel({ width: 5312, height: 2988 })).toBe("5.3K");
  });
  it("a frame rate the file doesn't give is not known, never Infinity", () => {
    for (const fps of [{ num: 30, den: 0 }, { num: 0, den: 0 }, { num: 0, den: 1 }]) {
      expect(fpsLabel(fps)).toBe("Not known");
      const r = rec("r1", { media: [m({ fps })] });
      expect(recordingWarnings(r, P).map((w) => w.text).join()).not.toMatch(/Filmed at/);
    }
  });
});

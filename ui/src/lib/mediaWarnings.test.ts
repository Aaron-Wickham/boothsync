import { describe, expect, it } from "vitest";
import type { MediaInfo } from "../api/types";
import { cam, media, project, rec } from "../test/fixtures";
import { colorLabel, fpsLabel, recordingWarnings, specLine, specShort, warningsFor } from "./mediaWarnings";

const m = (over: Partial<MediaInfo>) => ({ ...media("/Volumes/T7/Sets/012/GX010044.MP4"), ...over });
const one = (over: Partial<MediaInfo>, recOver = {}) => rec("r1", { media: [m(over)], ...recOver });
const P = project(); // 3840x2160 @ 29.97
const texts = (r = one({}), env?: { gplogLut: boolean }) => warningsFor(cam("Cam 2", [r]), P, env);

describe("warningsFor", () => {
  it("is empty for footage that matches the project", () => {
    expect(texts()).toEqual([]);
  });

  it("warns when fps differs from the project", () => {
    const w = texts(one({ fps: { num: 60000, den: 1001 } }));
    expect(w).toEqual([{ level: "warn", text: "59.94 fps; project is 29.97 fps. Will be conformed.", recId: "r1" }]);
  });

  it("warns on variable fps", () => {
    const w = texts(one({ variable_fps: true }));
    expect(w[0]).toMatchObject({ level: "warn", text: "Variable frame rate. Will be conformed to 29.97 fps." });
  });

  it("warns on unconfirmed low-confidence GP-Log, with the confirm action", () => {
    const w = texts(one({ color_profile: "gp_log", color_confidence: 0.72 }));
    expect(w).toEqual([
      { level: "warn", text: "Looks like GP-Log, the flat, grey-looking GoPro picture. Is it?", recId: "r1", action: "confirm-color" },
    ]);
  });

  it("does not ask to confirm GP-Log at 80% or more, or once the user confirmed (then says what they chose)", () => {
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.8 }))).toEqual([]);
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.5 }, { color_override: "gp_log" }))).toEqual([
      { level: "info", text: "Colour: GP-Log, set by you.", recId: "r1", action: "change-color" },
    ]);
  });

  it("says the colour the user set, with a Change action", () => {
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.5 }, { color_override: "standard" }))).toEqual([
      { level: "info", text: "Colour: Normal colour, set by you.", recId: "r1", action: "change-color" },
    ]);
  });

  it("errors with the LUT path when GP-Log is in force and the LUT is missing", () => {
    const w = texts(one({ color_profile: "gp_log", color_confidence: 0.95 }), { gplogLut: false });
    expect(w).toEqual([
      { level: "error", text: "GP-Log LUT missing. Put it at ~/.boothsync/luts/gplog_to_rec709.cube", recId: "r1", action: "check-lut" },
    ]);
  });

  it("has no LUT error when the LUT exists, is unknown, or the user said Standard", () => {
    const gp = one({ color_profile: "gp_log", color_confidence: 0.95 });
    expect(texts(gp, { gplogLut: true })).toEqual([]);
    expect(texts(gp, undefined)).toEqual([]);
    // the user said Normal colour: only the line saying so
    expect(texts(one({ color_profile: "gp_log", color_confidence: 0.95 }, { color_override: "standard" }), { gplogLut: false })).toEqual([
      { level: "info", text: "Colour: Normal colour, set by you.", recId: "r1", action: "change-color" },
    ]);
  });

  it("warns when resolution is below the project's", () => {
    const w = texts(one({ width: 1920, height: 1080 }));
    expect(w[0]).toMatchObject({ level: "warn", text: "1920×1080 is below the project's 3840×2160. Will be upscaled." });
  });

  it.each(["8:7", "4:3"])("notes a centre crop for %s", (aspect_label) => {
    expect(texts(one({ aspect_label }))).toEqual([{ level: "info", text: "Centre-cropped to 16:9 for the long-form.", recId: "r1" }]);
  });

  it("errors when there is no audio", () => {
    expect(texts(one({ has_audio: false }))).toEqual([{ level: "error", text: "No audio. Sync must be set by hand.", recId: "r1" }]);
  });

  it("errors when offline, naming the folder", () => {
    expect(texts(one({}, { offline: true }))[0]).toEqual({
      level: "error",
      text: "Offline. Connect the drive with /Volumes/T7/Sets/012.",
      recId: "r1",
    });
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

describe("spec line", () => {
  it("the card's short line: size, frame rate, the colour only when it isn't normal, length", () => {
    expect(specShort({ ...one({ width: 5312, height: 2988 }), duration_s: 1987.285 })).toBe("5.3K · 29.97 · 33:07");
    expect(specShort({ ...one({ width: 3840, height: 2160, color_profile: "gp_log", color_confidence: 1 }), duration_s: 100 })).toBe("4K · 29.97 · GP-Log · 1:40");
    expect(specShort({ ...one({ width: 1920, height: 1080 }), duration_s: 3725 })).toBe("1080p · 29.97 · 1:02:05");
  });

  it("prints the 8:7 GP-Log line", () => {
    const r = one({ width: 5312, height: 4648, aspect_label: "8:7", fps: { num: 60000, den: 1001 }, bit_depth: 10, color_profile: "gp_log", color_confidence: 0.72, duration_s: 1491.002 });
    expect(specLine({ ...r, duration_s: 1491.002 })).toBe("5312×4648 · 8:7 · 59.94 fps · 10-bit · GP-Log 72% · 0:24:51.002 · 1 chapter");
  });

  it("prints Standard, variable fps, and hides confidence at 100%", () => {
    expect(specLine(one({ variable_fps: true }))).toContain("29.97 fps (variable) · 8-bit · Standard");
    const gp = one({ color_profile: "gp_log", color_confidence: 1 });
    expect(colorLabel(gp, gp.media[0])).toBe("GP-Log");
    expect(fpsLabel({ num: 24000, den: 1001 })).toBe("23.976");
  });
});

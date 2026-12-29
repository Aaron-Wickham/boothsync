// @vitest-environment node
import { describe, expect, it } from "vitest";
import { formatDuration, formatOffset, formatStart, formatTimecode, parseOffset } from "./timecode";

const NTSC = { num: 30000, den: 1001 };
const NTSC60 = { num: 60000, den: 1001 };
const at = (frame: number, fps = NTSC) => (frame * fps.den) / fps.num;

describe("formatTimecode", () => {
  it("is drop-frame at 29.97 with a semicolon", () => {
    expect(formatTimecode(0, NTSC)).toBe("00:00:00;00");
    expect(formatTimecode(at(1799), NTSC)).toBe("00:00:59;29");
    expect(formatTimecode(at(1800), NTSC)).toBe("00:01:00;02");
    expect(formatTimecode(at(17982), NTSC)).toBe("00:10:00;00");
    expect(formatTimecode(at(17981), NTSC)).toBe("00:09:59;29");
    expect(formatTimecode(at(1800 + 1798), NTSC)).toBe("00:02:00;02");
  });

  it("is drop-frame at 59.94 dropping 4 frames", () => {
    expect(formatTimecode(at(3599, NTSC60), NTSC60)).toBe("00:00:59;59");
    expect(formatTimecode(at(3600, NTSC60), NTSC60)).toBe("00:01:00;04");
    expect(formatTimecode(at(35964, NTSC60), NTSC60)).toBe("00:10:00;00");
  });

  it("is non-drop with colons at other rates", () => {
    expect(formatTimecode(3661.5, { num: 25, den: 1 })).toBe("01:01:01:12");
    expect(formatTimecode(at(24, { num: 24000, den: 1001 }), { num: 24000, den: 1001 })).toBe("00:00:01:00");
    expect(formatTimecode(60, { num: 30, den: 1 })).toBe("00:01:00:00");
  });

  it("clamps negatives to zero", () => {
    expect(formatTimecode(-3, { num: 25, den: 1 })).toBe("00:00:00:00");
  });
});

describe("formatOffset", () => {
  it("writes H:MM:SS.mmm with a sign only when negative", () => {
    expect(formatOffset(0)).toBe("0:00:00.000");
    expect(formatOffset(75.5)).toBe("0:01:15.500");
    expect(formatOffset(-3725.0123)).toBe("-1:02:05.012");
    expect(formatOffset(59.9996)).toBe("0:01:00.000");
  });
});

describe("formatStart", () => {
  it("is minutes and seconds to the tenth, with hours only when needed", () => {
    expect(formatStart(-7.25)).toBe("-0:07.3");
    expect(formatStart(75.5)).toBe("1:15.5");
    expect(formatStart(-3725)).toBe("-1:02:05.0");
    expect(formatStart(-0.01)).toBe("0:00.0");
  });
  it("keeps the milliseconds when asked, and reads back", () => {
    expect(formatStart(-7.25, true)).toBe("-0:07.25");
    for (const v of [0, 1.5, -61.001, 3725.999]) expect(parseOffset(formatStart(v, true))).toBeCloseTo(v, 3);
  });
});

describe("parseOffset", () => {
  it("accepts H:MM:SS.mmm, M:SS.mmm and plain seconds", () => {
    expect(parseOffset("-1:02:05.012")).toBeCloseTo(-3725.012, 6);
    expect(parseOffset("0:01:15.5")).toBeCloseTo(75.5, 6);
    expect(parseOffset("-2:03.250")).toBeCloseTo(-123.25, 6);
    expect(parseOffset("12.345")).toBeCloseTo(12.345, 6);
    expect(parseOffset(" -7 ")).toBe(-7);
    expect(parseOffset("+1:00")).toBe(60);
  });
  it("rejects nonsense", () => {
    for (const bad of ["", "abc", "1:2:3:4", "1:75", "1::2", "--3", "1:00:99"]) expect(parseOffset(bad)).toBeNull();
  });
  it("round-trips formatOffset", () => {
    for (const v of [0, 1.5, -61.001, 3725.999, -0.004]) expect(parseOffset(formatOffset(v))).toBeCloseTo(v, 3);
  });
});

describe("formatDuration", () => {
  it("drops milliseconds and the hour when zero", () => {
    expect(formatDuration(1992.48)).toBe("33:12");
    expect(formatDuration(59.6)).toBe("1:00");
    expect(formatDuration(3725)).toBe("1:02:05");
  });
});

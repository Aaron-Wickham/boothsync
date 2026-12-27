import { describe, expect, it } from "vitest";
import { audioWarningLine, loudnessLine, loudnessTitle, loweredTarget, metres, micReason, num, peakLowerDb, savedFiles, soundSettings, warningLine } from "./exportExtras";

describe("export extras: words", () => {
  it("numbers use a real minus, and a plus only when asked", () => {
    expect(num(-14)).toBe("−14");
    expect(num(-18.24)).toBe("−18.2");
    expect(num(1.26, 1, true)).toBe("+1.3");
    expect(num(0, 1, true)).toBe("0");
    expect(metres(20)).toBe("20 m");
  });

  it("a room mic's line is what cost it most, else that it is clean", () => {
    const m = { camera_id: "c1", label: "GOPRO 1", measured: true, score: 0.5, coverage: 1, clipped: 0, rumble: 0, level_swing_db: 0, parts: {}, why: [], auto: false };
    expect(micReason(m)).toBe("Clean, steady sound");
    expect(micReason({ ...m, why: ["Sound for 80% of the music", "Wind or handling rumble"] })).toBe("Sound for 80% of the music");
    expect(micReason({ ...m, measured: false })).toBe("Not measured");
    expect(micReason(undefined)).toBeNull();
  });

  it("the loudness line and its tooltip", () => {
    const info = { target: -14, measured_lufs: -18.24, measured_true_peak_db: -0.8, trim_db: 4.24, lufs: -14, true_peak_db: -1, peak_limited: false };
    expect(loudnessLine(info)).toBe("Now quieter than YouTube");
    expect(loudnessLine({ ...info, measured_lufs: -14.6 })).toBe("Now as loud as YouTube");
    expect(loudnessLine({ ...info, measured_lufs: -9 })).toBe("Now louder than YouTube");
    expect(loudnessTitle(info, "off")).toBe("Now −18.2 LUFS, loudest moment −0.8 dB.");
    expect(loudnessTitle(info, "youtube")).toBe("Now −18.2 LUFS, loudest moment −0.8 dB. Your export: −14 LUFS, loudest moment −1 dB.");
    expect(loudnessLine({ ...info, measured_lufs: null })).toBe("The mix is silent");
  });

  it("an older engine's settings read as the defaults", () => {
    expect(soundSettings({ lead_s: 15, tail_s: 15, room_camera_id: null, crowd_level: "off", crowd_custom_db: -15, picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 })).toEqual({
      removePa: true, paMethod: "subtract", ride: true, loudness: "off", customLufs: -14, songSequences: false, multicam: false, posters: true, graded: false, codec: "h264", size: "project", quality: "standard", fps: "source", mp3: "high",
    });
  });

  it("the written files, in a fixed order, posters last", () => {
    expect(savedFiles({ markers: "/x/a markers.csv", tracklist: "/x/a tracklist.txt", posters: ["/x/p/01.jpg", "/x/p/02.jpg"] }).map((f) => [f.label, f.path])).toEqual([
      ["Tracklist", "/x/a tracklist.txt"],
      ["Markers .csv", "/x/a markers.csv"],
      ["2 posters", "/x/p/01.jpg"],
    ]);
    expect(savedFiles(undefined, ["/x/p/k.jpg"]).map((f) => f.label)).toEqual(["1 poster"]);
    expect(savedFiles(undefined)).toEqual([]);
  });
});

describe("export extras: warnings in one short line", () => {
  it("true peak keeps the dB to lower", () => {
    expect(warningLine("The master and the crowd together can peak at about +1.3 dB. Lower the mix by 2.3 dB in Premiere (or pick a lower crowd level) so it doesn't clip.")).toBe(
      "The music and crowd are too loud together",
    );
  });
  it("unreadable camera sound", () => {
    expect(warningLine("GOPRO 2's sound could not be read, so the crowd was left out.")).toBe("Can't read GOPRO 2's sound: no crowd");
    expect(warningLine("GOPRO 2's sound could not be read, so its level was not matched.")).toBe("Can't read GOPRO 2's sound: level not matched");
  });
  it("missing held-frame stills", () => {
    expect(warningLine('A held frame\'s picture couldn\'t be saved, so the picture is empty there. Look for "No footage here" markers in Premiere.')).toBe("A held frame is empty");
    expect(warningLine("3 held frames' pictures couldn't be saved, so the picture is empty there.")).toBe("3 held frames are empty");
  });
  it("a loudness that couldn't be reached", () => {
    expect(warningLine("The mix lands at -15.2 LUFS, not -14: louder would peak over -1 dB. A limiter in Premiere can take it the rest of the way.")).toBe("A little quieter than you asked: louder would distort");
  });
  it("anything else as it is", () => {
    expect(warningLine("GOPRO 2's files are offline: Premiere will ask you to find them.")).toBe("GOPRO 2's files are offline: Premiere will ask you to find them.");
  });
  it("a recording's clipped or silent sound", () => {
    expect(audioWarningLine("Its sound clips in 2.3% of it: too loud for its mic. Pick another camera for the room sound.")).toBe("Sound clips in 2.3%");
    expect(audioWarningLine("Its sound is silent: its mic may have been off.")).toBe("Silent: mic off?");
    expect(audioWarningLine("Its sound is silent for 40% of it.")).toBe("Silent for 40%");
    expect(audioWarningLine("Variable frame rate.")).toBe("Variable frame rate.");
  });
});

describe("the clipping fix", () => {
  it("reads how far to lower the mix, in whole dB rounded up; other warnings have no fix", () => {
    expect(peakLowerDb("The master and the crowd together can peak at about +2.0 dB. Lower the mix by 3.0 dB in Premiere (or pick a lower crowd level) so it doesn't clip.")).toBe(3);
    expect(peakLowerDb("The master and the crowd together can peak at about +0.3 dB. Lower the mix by 1.3 dB in Premiere.")).toBe(2);
    expect(peakLowerDb("GOPRO 2's sound could not be read, so the crowd was left out.")).toBeNull();
  });
  it("the Loudness target lowers the mix at least that much, inside −30 … −6 LUFS", () => {
    expect(loweredTarget(-10.4, 3)).toBe(-14);
    expect(loweredTarget(-11, 3)).toBe(-14);
    expect(loweredTarget(-2, 3)).toBe(-6);
    expect(loweredTarget(-29, 3)).toBe(-30);
  });
});

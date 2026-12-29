// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Clip } from "../api/types";
import { analysisData } from "../test/analysisFixtures";
import { addFailure, clipLength, clipSong, existingClip, partClipName, specFor, tooShort } from "./clipBank";
import { ApiError } from "../api/client";

const a = analysisData();
const clip = (o: Partial<Clip> = {}): Clip => ({
  id: "c", start: 394, end: 442, name: "Song 1 · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Song 1",
  drop_n: 1, bars: 24, drop_missing: false, drop_t: 410, created_at: "x", seconds: 48, in_range: true, stale: false, has_edit: false, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...o,
});

describe("clip bank rules", () => {
  it("a part clip is named '{song} · {part label}'", () => {
    expect(partClipName(a, a.parts[1])).toBe("Song 1 · Build");
    expect(partClipName(a, a.parts[4])).toBe("Song 2 · Mix");
  });
  it("specFor: a drop, a part, a range; never a possible drop or a single shot", () => {
    expect(specFor(a, { kind: "drop", drop: a.drops[0] }, null)).toEqual({ kind: "drop", t: 410 });
    expect(specFor(a, { kind: "possible", drop: a.drops[1] }, null)).toBeNull();
    expect(specFor(a, { kind: "range", parts: [], start: 300, end: 600 }, null)).toEqual({ kind: "span", start: 300, end: 600 });
    expect(specFor(a, null, { kind: "shot", start: 1, end: 2, anchor: 1 })).toBeNull();
    expect(specFor(a, null, { kind: "range", start: 1, end: 9, anchor: 1 })).toEqual({ kind: "span", start: 1, end: 9 });
  });
  it("a span under 4 beats is too short; a drop never is", () => {
    expect(tooShort({ kind: "span", start: 10, end: 11.9 }, a.grid)).toBe(true);
    expect(tooShort({ kind: "span", start: 10, end: 12 }, a.grid)).toBe(false);
    expect(tooShort({ kind: "drop", t: 410 }, a.grid)).toBe(false);
  });
  it("an existing clip is found by the drop's time, or by the span's ends within a frame", () => {
    expect(existingClip([clip()], { kind: "drop", t: 410 }, a, 1 / 30)?.id).toBe("c");
    expect(existingClip([clip()], { kind: "drop", t: 810 }, a, 1 / 30)).toBeNull();
    const s = clip({ source: "span", drop_t: null, start: 300, end: 410 });
    expect(existingClip([s], { kind: "span", start: 300.02, end: 410 }, a, 1 / 30)).not.toBeNull();
    expect(existingClip([s], { kind: "span", start: 300.2, end: 410 }, a, 1 / 30)).toBeNull();
  });
  it("a drop clip stays its drop's when the drop moves by up to half a beat, and goes to the nearer of two", () => {
    const at = (drop_t: number) => existingClip([clip({ drop_t })], { kind: "drop", t: 410 }, a, 1 / 30);
    expect(at(410.24)).not.toBeNull(); // half a beat at 120 BPM is 0.25 s
    expect(at(410.27)).toBeNull();
    const near = { ...a, drops: [a.drops[0], { ...a.drops[0], id: "near", t: 410.3, anchor_t: null }] };
    expect(existingClip([clip({ drop_t: 410.2 })], { kind: "drop", t: 410 }, near, 1 / 30)).toBeNull();
    expect(existingClip([clip({ drop_t: 410.2 })], { kind: "drop", t: 410.3 }, near, 1 / 30)).not.toBeNull();
  });
  it("row text: two songs as A to B, seconds over an unsure grid", () => {
    expect(clipSong(clip({ start: 900, end: 1100 }), a)).toBe("Song 1 to Song 2");
    expect(clipSong(clip({ song_label: "" , start: 5000, end: 5100 }), a)).toBe("Song unknown");
    expect(clipLength(clip(), a)).toBe("24 bars");
    expect(clipLength(clip({ start: 1490, end: 1540 }), a)).toBe("50 s");
  });
  it("an add failure says what to do", () => {
    expect(addFailure(new ApiError(400, "invalid_op", "Pick a longer range: a clip is at least one bar."))).toBe("A clip needs at least 4 beats.");
    expect(addFailure(new ApiError(0, "network", "down"))).toBe("Couldn't add the clip.");
  });
});

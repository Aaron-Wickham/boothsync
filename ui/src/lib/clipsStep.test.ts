import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { Clip } from "../api/types";
import {
  addEveryDropError,
  addEveryDropText,
  NO_DROPS_YET,
  clipLengthLine,
  clipRowState,
  clipsChangedSince,
  clipsExportErrorText,
  clipsStepDone,
  clipsStrip,
  exportableClips,
  exportThisWhy,
  leftOutLine,
  mmss,
  skippedLine,
} from "./clipsStep";

const clip = (over: Partial<Clip> = {}): Clip => ({
  id: "c1", start: 394, end: 436, name: "Song 1 · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Song 1",
  drop_n: 1, bars: 24, drop_missing: false, drop_t: 410, created_at: "2026-01-01T00:00:00Z", seconds: 42, in_range: true, stale: false,
  has_edit: false, export_state: "never", fade_out_s: 2, edit_settings: null, effect_settings: null, last_export: null, ...over,
});

describe("mmss", () => {
  it("floors to whole seconds, as the engine does", () => {
    expect(mmss(42)).toBe("0:42");
    expect(mmss(84.9)).toBe("1:24");
    expect(mmss(11.6)).toBe("0:11");
  });
});

describe("clipLengthLine", () => {
  it("reads 0:42 · 24 bars, or the time alone when the bars are unknown", () => {
    expect(clipLengthLine(clip())).toBe("0:42 · 24 bars");
    expect(clipLengthLine(clip({ bars: null }))).toBe("0:42");
    expect(clipLengthLine(clip({ bars: 1 }))).toBe("0:42 · 1 bar");
  });
});

describe("clipRowState", () => {
  it("names each state with its tone", () => {
    expect(clipRowState(clip({ export_state: "current" }))).toEqual({ text: "Exported", tone: "ok" });
    expect(clipRowState(clip({ export_state: "changed" }))).toEqual({ text: "Changed since export", tone: "warn" });
    expect(clipRowState(clip({ export_state: "never" }))).toEqual({ text: "Not exported yet", tone: "muted" });
    expect(clipRowState(clip({ stale: true, has_edit: true, export_state: "current" }))).toEqual({ text: "Needs a fresh cut", tone: "warn" });
    expect(clipRowState(clip({ seconds: 11.4, in_range: false }))).toEqual({ text: "Too short: 0:11", tone: "warn" });
    expect(clipRowState(clip({ seconds: 84, in_range: false }))).toEqual({ text: "Too long for a Reel: 1:24", tone: "warn" });
  });
  it("puts the length before a stale edit: a clip out of range can't go either way", () => {
    expect(clipRowState(clip({ seconds: 84, in_range: false, stale: true })).text).toBe("Too long for a Reel: 1:24");
  });
});

describe("exportableClips and the left-out line", () => {
  it("leaves out clips outside 15–60 s and stale ones", () => {
    const cs = [clip({ id: "a" }), clip({ id: "b", seconds: 84, in_range: false }), clip({ id: "c", stale: true }), clip({ id: "d", seconds: 12, in_range: false })];
    expect(exportableClips(cs).map((c) => c.id)).toEqual(["a"]);
  });
  it("says which clip and why, in the clip's own name", () => {
    expect(leftOutLine(clip({ name: "Song 1 · 0:12–1:36", seconds: 84, in_range: false }))).toBe("“Song 1 · 0:12–1:36” is left out: it's longer than 60 s.");
    expect(leftOutLine(clip({ seconds: 12, in_range: false }))).toBe("“Song 1 · Drop 1” is left out: it's shorter than 15 s.");
    expect(leftOutLine(clip({ stale: true }))).toBe("“Song 1 · Drop 1” is left out: it needs a fresh cut first.");
    expect(leftOutLine(clip())).toBeNull();
  });
});

describe("clipsStepDone", () => {
  it("is done once every clip is exported and current, and never with no clips", () => {
    expect(clipsStepDone([])).toBe(false);
    expect(clipsStepDone([clip({ export_state: "current" })])).toBe(true);
    expect(clipsStepDone([clip({ export_state: "current" }), clip({ id: "c2", export_state: "changed" })])).toBe(false);
    expect(clipsStepDone([clip({ export_state: "current" }), clip({ id: "c2", export_state: "never" })])).toBe(false);
  });
});

describe("clipsStrip", () => {
  it("says the spec's lines verbatim", () => {
    expect(clipsStrip({ kind: "empty" }).title).toBe("Make a clip for each drop, or drag across the timeline and press C.");
    expect(clipsStrip({ kind: "list", count: 6 }).title).toBe("6 clips. Open one to set its length, cuts and framing, then export.");
    expect(clipsStrip({ kind: "list", count: 1 }).title).toBe("1 clip. Open one to set its length, cuts and framing, then export.");
    expect(clipsStrip({ kind: "open" }).title).toBe("Set the length on the beat, frame each camera, then export.");
    expect(clipsStrip({ kind: "exported" }).title).toBe("Exported. Open Premiere and choose File › Import.");
    const first = clipsStrip({ kind: "no-analysis" });
    expect(first.title).toBe("Find your drops first.");
    expect(first.link).toBe("drops");
  });
  it("says a clip never changes the full set while listing", () => {
    expect(clipsStrip({ kind: "list", count: 6 }).body).toBe("Each clip is its own vertical edit: changing a clip never changes your full set.");
  });
});

describe("clipsExportErrorText", () => {
  it("says the known refusals plainly and anything else to try again, with the engine's words for Details", () => {
    const text = (e: unknown) => clipsExportErrorText(e).text;
    expect(text(new ApiError(409, "nothing_to_export", ""))).toBe("No clip can go yet: each one is left out, and the list says why.");
    expect(text(new ApiError(409, "master_offline", ""))).toBe("The master audio is offline. Reconnect it, then export.");
    expect(text(new ApiError(409, "no_synced_camera", ""))).toBe("No camera is synced yet. Sync one, then export.");
    expect(text(new ApiError(409, "no_analysis", ""))).toBe("Wait for the music analysis to finish, then export.");
    expect(clipsExportErrorText(new ApiError(0, "network", "down"))).toEqual({ text: "Can't reach the engine. Try again once it's back.", raw: null });
    expect(clipsExportErrorText(new ApiError(500, "export_failed", "boom"))).toEqual({ text: "Couldn't export. Try again.", raw: "export_failed: boom" });
    expect(clipsExportErrorText(new Error("x"))).toEqual({ text: "Couldn't export. Try again.", raw: "x" });
  });
});

describe("addEveryDropText", () => {
  it("says what was added, that every drop has one only for an empty list, and nothing without a list", () => {
    expect(addEveryDropText(["a", "b"], [clip()])).toBe("Added 2 clips.");
    expect(addEveryDropText([], [clip()])).toBe("Every drop already has a clip.");
    expect(addEveryDropText(null, [clip()])).toBeNull();
    expect(addEveryDropText("a", [clip()])).toBeNull();
  });

  it("says there are no drops yet when nothing was added and no clip sits on a drop", () => {
    expect(addEveryDropText([], [])).toBe(NO_DROPS_YET);
    expect(addEveryDropText([], [clip({ source: "span", drop_t: null }), clip({ drop_missing: true })])).toBe("No drops yet. Find drops first.");
  });
});

describe("addEveryDropError", () => {
  it("gives a plain reason where a retry can't help, Try again otherwise", () => {
    expect(addEveryDropError(new ApiError(409, "no_analysis", "wait"))).toBe("Wait for the music analysis to finish, then add the clips.");
    expect(addEveryDropError(new ApiError(400, "invalid_op", "A set holds at most 1000 clips. Remove some first."))).toBe(
      "A set holds at most 1000 clips. Remove some first.",
    );
    expect(addEveryDropError(new ApiError(0, "network", "down"))).toBe("Can't reach the engine. Try again once it's back.");
    expect(addEveryDropError(new ApiError(500, "boom", "x"))).toBe("Couldn't add the clips. Try again.");
    expect(addEveryDropError(null)).toBe("Couldn't add the clips. Try again.");
  });
});

describe("exportThisWhy and skippedLine", () => {
  it("says why a clip can't be exported, length first", () => {
    expect(exportThisWhy(clip(), false)).toBeNull();
    expect(exportThisWhy(clip({ seconds: 84, in_range: false }), true)).toBe("Too long for a Reel: 1:24");
    expect(exportThisWhy(clip({ seconds: 11.4, in_range: false }), false)).toBe("Too short: 0:11");
    expect(exportThisWhy(clip({ stale: true }), false)).toBe("Re-cut it first: something in it changed.");
    expect(exportThisWhy(clip(), true)).toBe("Re-cut it first: something in it changed.");
    expect(skippedLine({ id: "x", name: "Song 1 · 0:12–1:36", reason: "Too long for a Reel: 1:24" })).toBe("“Song 1 · 0:12–1:36” is left out (Too long for a Reel: 1:24).");
  });
});

describe("clipsChangedSince", () => {
  it("ignores the export's own marks and catches a real change", () => {
    const before = [clip(), clip({ id: "c2", export_state: "changed" })];
    const marked = before.map((c) => ({ ...c, export_state: "current" as const, has_edit: true, edit_settings: c.edit_settings ?? { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] } }));
    expect(clipsChangedSince(before, marked)).toBe(false);
    expect(clipsChangedSince(marked, [marked[0], { ...marked[1], export_state: "changed" }])).toBe(true);
    expect(clipsChangedSince(before, [before[0], { ...before[1], fade_out_s: 3 }])).toBe(true);
    expect(clipsChangedSince(before, [before[0], { ...before[1], name: "Closing" }])).toBe(true);
    expect(clipsChangedSince(before, [before[0], { ...before[1], stale: true }])).toBe(true);
    expect(clipsChangedSince(before, [before[0]])).toBe(true);
  });
});

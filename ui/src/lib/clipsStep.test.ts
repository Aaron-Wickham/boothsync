// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import type { Clip } from "../api/types";
import { job } from "../test/fixtures";
import { clipAutoName,
  addEveryDropError,
  addEveryDropText,
  NO_DROPS_YET,
  clipTime,
  bestFirst,
  cardState,
  clipSource,
  pickWord,
  type CardWork,
  clipsChangedSince,
  clipsExportErrorText,
  clipsStepDone,
  exportableClips,
  exportThisWhy,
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

describe("clipTime", () => {
  it("reads the length alone; the bars are in the open clip", () => {
    expect(clipTime(clip())).toBe("0:42");
  });
});

describe("cardState", () => {
  const said = (over: Partial<Clip>, work: CardWork = {}) => cardState(clip(over), work).text;
  const job = (status: "queued" | "running" | "done" | "failed", progress = 0) => ({ job: { id: "j", kind: "render" as const, project_id: "p", target: "c1", status, progress, message: "", error: null }, starting: false, error: null });
  it("says what is true of the clip, in words, with a dot that matches", () => {
    expect(cardState(clip())).toEqual({ kind: "ready", text: "Not saved yet", dot: "idle" });
    expect(cardState(clip({ stale: true, export_state: "current" }))).toEqual({ kind: "recut", text: "Needs a re-cut", dot: "review" });
    expect(said({ export_state: "changed" })).toBe("Changed since saved");
    expect(said({ seconds: 11.4, in_range: false })).toBe("Too short: 0:11");
    expect(said({ seconds: 84, in_range: false, stale: true })).toBe("Too long for a Reel: 1:24"); // re-cutting wouldn't help
  });
  it("tells its own video from a place in a Premiere file", () => {
    const at = (path: string) => ({ export_state: "current" as const, last_export: { path, at: "t", fingerprint: "f" } });
    expect(said(at("/x/Song 1.mp4"))).toBe("Saved");
    expect(said(at("/x/clips.xml"))).toBe("In a Premiere file");
  });
  it("shows what is happening first: a re-cut, waiting, saving with its share, then how it went", () => {
    expect(said({ stale: true }, { recutting: true })).toBe("Re-cutting…");
    expect(said({ stale: true }, { recutFailed: true })).toBe("Couldn't re-cut");
    expect(said({}, { render: job("queued") })).toBe("Waiting to save");
    expect(said({}, { render: job("running", 0.4) })).toBe("Saving 40%");
    expect(said({}, { render: job("failed") })).toBe("Couldn't save");
    expect(said({}, { render: job("done", 1) })).toBe("Saved"); // even before the engine marks it
    expect(said({ export_state: "changed" }, { render: job("done", 1) })).toBe("Changed since saved");
  });
});

describe("bestFirst, pickWord and clipSource", () => {
  const ranked = (n: number) => Array.from({ length: n }, (_, i) => clip({ id: `r${i + 1}`, rank: i + 1, start: 100 - i }));
  it("orders by rank, then the rest as they come in the set", () => {
    const cs = [clip({ id: "late", start: 900 }), clip({ id: "two", rank: 2 }), clip({ id: "early", start: 5 }), clip({ id: "one", rank: 1, start: 999 })];
    expect([...cs].sort(bestFirst).map((c) => c.id)).toEqual(["one", "two", "early", "late"]);
  });
  it("names the best, and the next two only among five or more", () => {
    expect(ranked(5).map((c, _, all) => pickWord(c, all))).toEqual(["Best pick", "Strong pick", "Strong pick", null, null]);
    expect(ranked(3).map((c, _, all) => pickWord(c, all))).toEqual(["Best pick", null, null]);
    expect(pickWord(ranked(1)[0], ranked(1))).toBeNull();
  });
  it("says where a renamed clip comes from; an automatic name already does", () => {
    expect(clipSource(clip())).toBeNull();
    expect(clipSource(clip({ name: "Opener", auto_name: false }))).toBe("Song 1, drop 1");
    expect(clipSource(clip({ name: "Opener", auto_name: false, source: "span", drop_n: null }))).toBe("Song 1");
  });
});

describe("exportableClips", () => {
  it("leaves out clips outside 15–60 s and stale ones", () => {
    const cs = [clip({ id: "a" }), clip({ id: "b", seconds: 84, in_range: false }), clip({ id: "c", stale: true }), clip({ id: "d", seconds: 12, in_range: false })];
    expect(exportableClips(cs).map((c) => c.id)).toEqual(["a"]);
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

it("a drop past the first hour is named by hours, as everywhere else", () => {
  expect(clipAutoName(clip({ auto_name: false, name: "Mine", source: "drop", song_label: undefined, drop_n: null, drop_t: 3665 }))).toBe("Drop at 1:01:05");
});

describe("clipsExportErrorText", () => {
  it("says the known refusals plainly and anything else to try again, with the engine's words for Details", () => {
    const text = (e: unknown) => clipsExportErrorText(e).text;
    expect(text(new ApiError(409, "nothing_to_export", ""))).toBe("No clip can go yet: each card says why.");
    expect(text(new ApiError(409, "master_offline", ""))).toBe("The music is offline. Reconnect it, then export.");
    expect(text(new ApiError(409, "no_synced_camera", ""))).toBe("No camera is in time yet. Sync one, then export.");
    // one that failed is not waited for: the engine's own words
    expect(text(new ApiError(409, "no_analysis", "The music analysis failed. Run it again, then try again."))).toBe("The music analysis failed. Run it again, then try again.");
    expect(text(new ApiError(409, "no_analysis", ""))).toBe("Wait for the music analysis to finish, then export.");
    expect(clipsExportErrorText(new ApiError(0, "network", "down"))).toEqual({ text: "BoothSync isn't responding. Try again in a moment.", raw: null });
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
    expect(addEveryDropError(new ApiError(0, "network", "down"))).toBe("BoothSync isn't responding. Try again in a moment.");
    expect(addEveryDropError(new ApiError(500, "boom", "x"))).toBe("Couldn't add the clips. Try again.");
    expect(addEveryDropError(null)).toBe("Couldn't add the clips. Try again.");
  });
});

describe("exportThisWhy and skippedLine", () => {
  it("says why a clip can't be exported, length first", () => {
    expect(exportThisWhy(clip(), false)).toBeNull();
    expect(exportThisWhy(clip({ seconds: 84, in_range: false }), true)).toBe("Too long for a Reel: 1:24");
    expect(exportThisWhy(clip({ seconds: 11.4, in_range: false }), false)).toBe("Too short: 0:11");
    expect(exportThisWhy(clip({ stale: true }), false)).toBe("Re-cut it first: the song map or sync changed.");
    expect(exportThisWhy(clip(), true)).toBe("Re-cut it first: the song map or sync changed.");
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

it("a time past the hour has its hours, and a video being saved never reads 100%", () => {
  expect(mmss(3665.9)).toBe("1:01:05");
  expect(cardState(clip(), { render: { job: job("j", { status: "running", progress: 0.996 }), starting: false, error: null } }).text).toBe("Saving 99%");
});

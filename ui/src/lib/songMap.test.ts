// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AnalysisView } from "../api/types";
import { analysisData, drop, part, ready, song, steadyGrid } from "../test/analysisFixtures";
import {
  analysedFooter,
  barNumbers,
  barsIn,
  chipLayout,
  beatLines,
  bpmText,
  dropAccessibleName,
  dropDescription,
  dropName,
  fmtMinSec,
  dropReasons,
  energyLevel,
  fitLabel,
  hitTest,
  mapState,
  needsCheck,
  nextCheck,
  orphanLines,
  partLabel,
  possibleHeadHidden,
  preRoll,
  resolveSelection,
  songBpmText,
  stepDrop,
  toCheck,
  unsureSummary,
  type MapContext,
} from "./songMap";

const FIT = { start: 0, end: 2000 };

describe("labels", () => {
  it("names part kinds in sentence case; a user name replaces the word", () => {
    expect(partLabel(part("p", "breakdown", 0, 1))).toBe("Breakdown");
    expect(partLabel(part("p", "groove", 0, 1))).toBe("Groove");
    expect(partLabel(part("p", "build", 0, 1))).toBe("Build");
    expect(partLabel(part("p", "drop", 0, 1))).toBe("Drop");
    expect(partLabel(part("p", "mix", 0, 1))).toBe("Mix");
    expect(partLabel(part("p", "build", 0, 1, "s1", "Riser"))).toBe("Riser");
  });

  it("fit rule: the full label when it fits with 8 px padding each side, else the short one, else nothing", () => {
    // estimate: 0.6 em per character at 12 px = 7.2 px
    expect(fitLabel(200, ["Song 1 · 140.0 BPM", "Song 1"])).toBe("Song 1 · 140.0 BPM");
    expect(fitLabel(60, ["Song 1 · 140.0 BPM", "Song 1"])).toBe("Song 1");
    expect(fitLabel(20, ["Song 1 · 140.0 BPM", "Song 1"])).toBe("");
    expect(fitLabel(24, ["Build", "↗"])).toBe("↗");
    expect(fitLabel(23, ["Build", "↗"])).toBe("");
  });

  it("BPM text: one value, or min to max when the grid tempo inside the song spans more than 1 BPM", () => {
    expect(bpmText([140, 140.4, 140.9])).toBe("140.4 BPM");
    expect(bpmText([139.1, 140, 142.9])).toBe("139.1 to 142.9 BPM");
    expect(bpmText([])).toBe("");
    const a = analysisData();
    expect(songBpmText(a.grid, a.songs[0])).toBe("120.0 BPM");
    expect(songBpmText(a.grid, a.songs[1])).toBe("121.0 to 123.0 BPM");
    expect(songBpmText(steadyGrid(0, 0), song("s1", 0, 10, 0))).toBe("");
  });

  it("energy: the mean over the part's bars, < 0.34 low, < 0.67 medium, else high", () => {
    const e: [number, number][] = [[1, 0.1], [2, 0.3], [3, 0.6], [4, 0.9], [5, 0.7]];
    expect(energyLevel(e, [1, 2])).toBe("low"); // 0.2
    expect(energyLevel(e, [2, 3])).toBe("medium"); // 0.45
    expect(energyLevel(e, [4, 5])).toBe("high"); // 0.8
    expect(energyLevel([[1, 0.335], [2, 0.335]], [1, 2])).toBe("low");
    expect(energyLevel([[1, 0.34]], [1, 1])).toBe("medium");
    expect(energyLevel([[1, 0.67]], [1, 1])).toBe("high");
    expect(energyLevel(e, null)).toBeNull();
    expect(energyLevel(e, [9, 10])).toBeNull();
  });

  it("bars of a part: the first and last downbeat inside it", () => {
    const g = steadyGrid(); // bar n at 10 + 2(n - 1)
    expect(barsIn(g, 10, 300)).toEqual([1, 145]);
    expect(barsIn(g, 410, 600)).toEqual([201, 295]);
    expect(barsIn(g, 410.5, 411)).toBeNull();
  });

  it("drop title counts visible drops within the song", () => {
    const a = analysisData();
    expect(dropName(a, a.drops[0])).toBe("Drop 1 · Song 1");
    expect(dropName(a, a.drops[2])).toBe("Drop 2 · Song 1");
    expect(dropName(a, a.drops[3])).toBe("Drop 1 · Song 2");
    expect(dropName(a, a.drops[1])).toBe("Possible drop · Song 1");
    const named = analysisData({ songs: [song("s1", 10, 1000, 120, "Opener"), song("s2", 1000, 1990, 122)] });
    expect(dropName(named, named.drops[0])).toBe("Drop 1 · Opener");
  });

  it("drop flags: ▲ warnings for untimed, off downbeat and contested; a beat-unsure timed drop gets a note", () => {
    expect(dropReasons(drop(1))).toEqual([]);
    expect(dropReasons(drop(1, { timed: false }))).toEqual([
      { level: "warn", short: "time not confirmed", text: "Time not confirmed. The auto-cut will hold through it instead of cutting here." },
    ]);
    expect(dropReasons(drop(1, { timed: false, off_downbeat: true })).map((r) => r.short)).toEqual(["not on beat 1"]);
    expect(dropReasons(drop(1, { phase_contested: true })).map((r) => r.text)).toEqual(["Bar start is unsure here. Check that this is beat 1."]);
    expect(dropReasons(drop(1, { beat_unsure: true }))).toEqual([{ level: "info", short: "", text: "Timed from its own kick; the beat around it is unsure." }]);
  });

  it("a confirmed drop keeps the engine's unsure flags but needs no check and shows no warnings", () => {
    const c = drop(1, { confirmed: true, timed: true, beat_unsure: true, phase_contested: true });
    expect(needsCheck(c)).toBe(false);
    expect(dropReasons(c)).toEqual([]);
    expect(needsCheck(drop(1, { phase_contested: true }))).toBe(true);
    // a bar shift can still put a confirmed drop off beat 1: that needs a check again
    expect(needsCheck(drop(1, { confirmed: true, timed: false, off_downbeat: true }))).toBe(true);
  });
});

describe("hitTest", () => {
  const markers = [
    { kind: "drop" as const, t: 100 },
    { kind: "possible" as const, t: 110 },
    { kind: "possible" as const, t: 400 },
  ];
  // 2 s per px
  it("picks the nearest marker within 12 px", () => {
    expect(hitTest(markers, 200 + 6, FIT, 1000)?.t).toBe(400);
    expect(hitTest(markers, 200 + 13, FIT, 1000)).toBeNull();
  });
  it("prefers a visible drop over a possible one in range, even a nearer possible one", () => {
    // x 54: drop at 50 px (4 px), possible at 55 px (1 px)
    expect(hitTest(markers, 54, FIT, 1000)).toEqual({ kind: "drop", t: 100 });
    expect(hitTest(markers, 63, FIT, 1000)).toEqual({ kind: "possible", t: 110 });
  });
});

describe("possible-drop heads", () => {
  // 2 s per px: --hit-min (24 px) is 48 s
  const drops = [drop(100), drop(200, { visible: false }), drop(230, { visible: false }), drop(400, { visible: false }), drop(140, { visible: false })];
  it("a head is hidden when any other marker, drop or possible, is within --hit-min px", () => {
    const hidden = (t: number) => possibleHeadHidden(drops.find((d) => d.t === t)!, drops, FIT, 1000);
    expect(hidden(200)).toBe(true); // a possible 15 px away
    expect(hidden(230)).toBe(true);
    expect(hidden(140)).toBe(true); // a drop 20 px away
    expect(hidden(400)).toBe(false); // alone
    expect(possibleHeadHidden(drops[0], drops, FIT, 1000)).toBe(false); // visible drops have no head to hide
  });
});

describe("beat grid and bar numbers", () => {
  const g = steadyGrid(); // 0.5 s beats, 2 s bars
  it("draws no beat lines while a beat is under 8 px", () => {
    expect(beatLines(g, { start: 0, end: 70 }, 1000)).toEqual([]); // 7.1 px per beat
  });
  it("draws one line per beat in view at 8 px or more, downbeats marked", () => {
    const lines = beatLines(g, { start: 10, end: 20 }, 1000); // 50 px per beat
    expect(lines).toHaveLength(20);
    expect(lines[0]).toEqual({ x: 0, down: true });
    expect(lines[1]).toEqual({ x: 50, down: false });
    expect(lines[4].down).toBe(true);
    expect(beatLines(g, { start: 0, end: 62.5 }, 1000)).toHaveLength(105); // exactly 8 px
  });
  it("labels bars only when a bar is at least 40 px wide", () => {
    expect(barNumbers(g, { start: 0, end: 60 }, 1000)).toEqual([]); // 33 px per bar
    expect(barNumbers(g, { start: 10, end: 20 }, 1000)).toEqual([
      { x: 0, bar: 1 },
      { x: 200, bar: 2 },
      { x: 400, bar: 3 },
      { x: 600, bar: 4 },
      { x: 800, bar: 5 },
    ]);
  });
  it("A pre-roll: 2 bars (8 beats) before", () => {
    expect(preRoll(g, 410)).toBe(406);
    expect(preRoll(g, 11)).toBe(10);
    expect(preRoll(steadyGrid(0, 0), 20)).toBe(16);
  });
});

describe("To check and navigation", () => {
  const a = analysisData();
  it("lists the drops waiting for a yes or no and bar start unsure stretches in time order", () => {
    expect(toCheck(a).map((c) => [c.kind, c.t, c.label])).toEqual([
      ["drop", 410, "Song 1 · Drop 1: not checked yet"],
      ["drop", 810, "Song 1 · Drop 2: time not confirmed"],
      ["contested", 1700, "Bar start unsure at 28:20"],
      ["drop", 1710, "Song 2 · Drop 1: bar start unsure"],
    ]);
  });
  it("⇧N goes to the next item after the reference time and wraps", () => {
    const items = toCheck(a);
    expect(nextCheck(items, 0)?.t).toBe(410);
    expect(nextCheck(items, 810)?.t).toBe(1700);
    expect(nextCheck(items, 1710)?.t).toBe(410);
    expect(nextCheck([], 0)).toBeNull();
  });
  it("[ and ] step through visible drops only", () => {
    expect(stepDrop(a.drops, 500, 1)?.t).toBe(810);
    expect(stepDrop(a.drops, 600, 1)?.t).toBe(810);
    expect(stepDrop(a.drops, 600, -1)?.t).toBe(410);
    expect(stepDrop(a.drops, 410, -1)).toBeNull();
    expect(stepDrop(a.drops, 1710, 1)).toBeNull();
  });
  it("⌥[ and ⌥] step through possible drops only", () => {
    expect(stepDrop(a.drops, 0, 1, "possible")?.t).toBe(600);
    expect(stepDrop(a.drops, 600, 1, "possible")).toBeNull();
    expect(stepDrop(a.drops, 1000, -1, "possible")?.t).toBe(600);
    // playing, just past a drop: previous is the one before it; paused, it is that drop
    expect(stepDrop(a.drops, 810.5, -1, "drop", true)?.t).toBe(410);
    expect(stepDrop(a.drops, 810.5, -1)?.t).toBe(810);
  });
});

describe("selection", () => {
  const a = analysisData();
  it("re-resolves by kind and time, never by id", () => {
    expect(resolveSelection(a, { kind: "drop", t: 410.4 })).toMatchObject({ kind: "drop", drop: { t: 410 } });
    expect(resolveSelection(a, { kind: "drop", t: 600 })).toBeNull(); // a possible drop is not a drop
    expect(resolveSelection(a, { kind: "possible", t: 600 })).toMatchObject({ kind: "possible", drop: { t: 600 } });
    expect(resolveSelection(a, { kind: "drop", t: 430 })).toBeNull(); // nothing within 2 beats
    expect(resolveSelection(a, { kind: "part", t: 450 })).toMatchObject({ kind: "part", part: { id: "p3" } });
    expect(resolveSelection(a, { kind: "song", t: 1200 })).toMatchObject({ kind: "song", song: { id: "s2" }, index: 1 });
    expect(resolveSelection(a, { kind: "boundary", t: 1000 })).toMatchObject({ kind: "boundary", index: 1 });
    expect(resolveSelection(a, { kind: "boundary", t: 10 })).toBeNull();
    expect(resolveSelection(a, { kind: "range", t: 350, t2: 650 })).toMatchObject({ kind: "range", parts: [{ id: "p2" }, { id: "p3" }, { id: "p4" }] });
    expect(resolveSelection(a, { kind: "unsure", t: 1510 })).toMatchObject({ kind: "unsure", span: [1500, 1531] });
    expect(resolveSelection(a, { kind: "contested", t: 1700 })).toMatchObject({ kind: "contested", span: [1700, 1736] });
  });
});

describe("summary lines", () => {
  it("beat unsure total and stretch count", () => {
    const g = steadyGrid();
    expect(unsureSummary(g)).toBeNull();
    g.unsure = [[100, 131]];
    expect(unsureSummary(g)).toBe("Beat unsure: 0:31 in 1 stretch");
    g.unsure = [[100, 131], [200, 260]];
    expect(unsureSummary(g)).toBe("Beat unsure: 1:31 in 2 stretches");
  });
  it("footer from created_at and the sum of timings", () => {
    expect(analysedFooter("2026-11-17T21:14:05", { stems: 100, beats: 51 })).toBe("Analyzed Nov 17, 21:14 · took 2:31");
    expect(analysedFooter("not a date", { stems: 100, beats: 51 })).toBe("Took 2:31");
  });
  it("orphaned edits read as plain sentences", () => {
    expect(
      orphanLines({
        drops_moved: [{ from_t: 1357, to_t: 1361, orphaned: true }, { from_t: 10, to_t: 12, orphaned: false }],
        drops_added: [{ t: 65, orphaned: true }],
        names: [{ target: "song", t: 5, name: "Opener", orphaned: true }],
      }),
    ).toEqual(["Drop moved from 22:37: no drop found there now", "Drop added at 1:05: no bar line there now", "Name “Opener” at 0:05: nothing there now"]);
  });
  it("orphaned confirmations read as plain sentences too", () => {
    expect(
      orphanLines({ bars_confirmed: [{ start: 1695, end: 1726, orphaned: true }], drops_confirmed: [{ t: 810, orphaned: true }] }),
    ).toEqual(["Bar lines confirmed in 28:15 – 28:46: no bar start unsure stretch there now", "Drop time confirmed at 13:30: no drop found there now"]);
  });
  it("an orphaned \"not a drop\" reads as a plain sentence", () => {
    expect(orphanLines({ drops_dismissed: [{ t: 600, orphaned: true }, { t: 900, orphaned: false }] })).toEqual([
      "A \u201cnot a drop\u201d you marked no longer matches a possible drop.",
    ]);
  });
});

describe("mapState", () => {
  const ok: MapContext = { masterSet: true, masterOffline: false, engineLost: false };
  const st = (v: AnalysisView | null, o = ok) => mapState(v, o);

  it("master unset", () => {
    expect(st({ status: "pending", detail: "no_master" }, { ...ok, masterSet: false })).toMatchObject({ phase: "unset", note: { text: "No music yet." } });
  });
  it("queued and running, first analysis: no data, empty rows", () => {
    expect(st({ status: "pending", job_id: "a1", progress: 0, message: "" })).toMatchObject({
      phase: "queued", head: "Queued", note: { text: "Music analysis is queued." }, data: null,
    });
    expect(st({ status: "running", job_id: "a1", progress: 0.42, message: "Splitting the song (3/8)" })).toMatchObject({
      phase: "running", head: "Analyzing… 42%", note: { text: "Analyzing the music…" },
    });
  });
  it("re-run of the same master keeps the map at full strength", () => {
    const s = st({ ...ready(), status: "running", progress: 0.1 });
    expect(s).toMatchObject({ phase: "ready", head: "Re-analyzing… 10%", dim: false, readOnly: false, note: null });
    expect(s.data).not.toBeNull();
  });
  it("ready: drop count, to check count, no note", () => {
    expect(st(ready())).toMatchObject({ phase: "ready", head: "3 drops", toCheck: 3, note: null, dim: false });
    expect(st(ready({ drops: [drop(410)] }))).toMatchObject({ head: "1 drop", toCheck: 1 }); // the bar start unsure stretch
  });
  it("ready without beats says so", () => {
    expect(st(ready({ grid: steadyGrid(0, 0), drops: [], parts: [] }))).toMatchObject({ noBeats: true, note: { text: "No steady beat found in this music." } });
  });
  it("stale with the previous map: 45%, read-only, badge, note by job state", () => {
    const live = st({ ...ready(), status: "stale", progress: 0.42 });
    expect(live).toMatchObject({ phase: "stale", dim: true, readOnly: true, badge: "Out of date", head: "Re-analyzing… 42%" });
    expect(live.note).toEqual({ text: "The music changed. Showing the last song map until the new one is ready." });
    const idle = st({ ...ready(), status: "stale" });
    expect(idle).toMatchObject({ head: "", note: { text: "The music changed.", action: "rerun" } });
  });
  it("stale after an app update (same master): says BoothSync got better, never 'the new master'", () => {
    const up = st({ ...ready(), status: "stale", stale_reason: "version", job_id: "a2", progress: 0.3 });
    expect(up).toMatchObject({
      phase: "stale",
      staleNotice: "BoothSync got better at finding drops. Your drops and edits stay.",
      staleProgress: "Re-analyzing…",
    });
    expect(up.note?.text).not.toMatch(/master/);
    const moved = st({ ...ready(), status: "stale", stale_reason: "master", job_id: "a2", progress: 0.3 });
    expect(moved).toMatchObject({ staleProgress: "Analyzing the new music…" });
  });
  it("stale for another master path is analysing the new master", () => {
    expect(st({ status: "stale", job_id: "a2", progress: 0.2, message: "" })).toMatchObject({
      phase: "running", head: "Analyzing… 20%", note: { text: "Analyzing the new music." }, data: null,
    });
    expect(st({ status: "stale" })).toMatchObject({ phase: "queued", head: "Queued", note: { text: "Analyzing the new music." } });
  });
  it("stale for another path with the master offline: nothing can run", () => {
    expect(st({ status: "stale" }, { ...ok, masterOffline: true })).toMatchObject({ phase: "offline", head: "Music offline", note: { text: "Connect the music's drive to analyze it." } });
  });
  it("a cancelled job (a job id, no progress, no data) is idle with Re-run, never 'queued'", () => {
    for (const status of ["pending", "stale"] as const)
      expect(st({ status, job_id: "a1" })).toMatchObject({
        phase: "idle", head: "Canceled", live: false, note: { text: "Music analysis was canceled.", action: "rerun" }, rerunBlocked: null,
      });
    expect(st({ status: "pending", job_id: "a1" }, { ...ok, masterOffline: true })).toMatchObject({ phase: "offline" });
  });
  it("GET failed: no data -> a reload note; with data -> kept, dimmed and read-only", () => {
    expect(st(null, { ...ok, fetchError: true })).toMatchObject({ phase: "error", note: { text: "Couldn't load the song map.", action: "reload" } });
    expect(st(ready(), { ...ok, fetchError: true })).toMatchObject({ phase: "ready", dim: true, readOnly: true, badge: "Out of date" });
    // engine lost: last data read-only, not dimmed (the shell's notice says why)
    expect(st(ready(), { ...ok, fetchError: true, engineLost: true })).toMatchObject({ dim: false, readOnly: true });
  });
  it("failed, with the copy by code", () => {
    expect(st({ status: "failed", detail: "boom" })).toMatchObject({
      phase: "failed", head: "Analysis failed", note: { text: "Music analysis failed.", action: "retry" },
      failure: { text: "Music analysis failed.", detail: "boom", action: "retry" },
    });
    expect(st({ status: "failed", code: "model_unavailable", detail: "ModelUnavailable: x" }).failure).toEqual({
      text: "BoothSync needs one download to find your drops. Connect to the internet, then try again.",
      detail: "ModelUnavailable: x",
      action: "retry",
    });
    expect(st({ status: "failed", code: "model_download_failed", detail: "ModelDownloadFailed: offline" }).failure).toEqual({
      text: "Couldn't download what BoothSync needs to find drops (84 MB, once). Connect to the internet, then try again.",
      detail: "ModelDownloadFailed: offline",
      action: "retry",
    });
    expect(st({ status: "failed", code: "unreadable_analysis", detail: "x" }).failure).toMatchObject({
      text: "The saved analysis couldn't be read. Re-run it to rebuild the map.", action: "rerun",
    });
  });
  it("failed while a previous analysis exists: shown at 45%, read-only", () => {
    expect(st({ ...ready(), status: "failed", current: false, detail: "boom" })).toMatchObject({ phase: "failed", dim: true, readOnly: true, badge: "Out of date" });
  });
  it("failed re-run of the current master: the map stays at full strength and editable, the failure notice above it", () => {
    const s = st({ ...ready(), status: "failed", current: true, detail: "boom" });
    expect(s).toMatchObject({ phase: "failed", dim: false, readOnly: false, head: "Analysis failed", note: null, failure: { text: "Music analysis failed.", action: "retry" } });
    expect(s.badge).toBeUndefined();
    expect(s.toCheck).toBe(3);
  });
  it("master offline: none -> connect the drive; with an analysis -> shown, re-run blocked", () => {
    expect(st({ status: "pending", detail: "master_offline" }, { ...ok, masterOffline: true })).toMatchObject({
      phase: "offline", head: "Music offline", note: { text: "Connect the music's drive to analyze it." },
    });
    expect(st(ready(), { ...ok, masterOffline: true })).toMatchObject({ phase: "ready", readOnly: false, rerunBlocked: "Connect the drive to re-run." });
  });
  it("engine lost: last data read-only", () => {
    expect(st(ready(), { ...ok, engineLost: true })).toMatchObject({ phase: "ready", readOnly: true, dim: false });
  });
});

describe("span chips", () => {
  const g = steadyGrid();
  it("a chip fits its span or is tight; a chip that would overlap the previous one is tight", () => {
    g.unsure = [[100, 300]];
    g.contested = [[200, 600], [700, 710]];
    const chips = chipLayout(g, FIT, 1000);
    // 2 s per px: the unsure chip covers ~54..135 px; the overlapping contested span's chip would start at 104 px
    expect(chips.map((c) => [c.kind, c.a, c.fits])).toEqual([
      ["unsure", 100, true],
      ["contested", 200, false],
      ["contested", 700, false], // 5 px: too narrow
    ]);
  });
  it("bar numbers under a visible chip are left out", () => {
    g.unsure = [[10, 20]];
    g.contested = [];
    const view = { start: 10, end: 20 }; // 200 px per bar
    const chips = chipLayout(g, view, 1000);
    expect(chips[0].fits).toBe(true);
    expect(barNumbers(g, view, 1000, chips).map((b) => b.bar)).toEqual([2, 3, 4, 5]);
  });
});

describe("words for a drop and for lengths", () => {
  it("a drop added by hand has no bars to count, so none are claimed", () => {
    expect(dropDescription(drop(10, { source: "user", absence_bars: 0 }))).toBe("");
    expect(dropAccessibleName(analysisData(), drop(10, { source: "user", absence_bars: 0 }))).not.toMatch(/kick/);
    expect(dropDescription(drop(10, { absence_bars: 0 }))).toBe("Kick and bass come back.");
  });
  it("counts one bar as one bar", () => {
    expect(dropDescription(drop(10, { absence_bars: 1 }))).toBe("Kick and bass come back after 1 bar.");
    expect(dropDescription(drop(10, { absence_bars: 16 }))).toBe("Kick and bass come back after 16 bars.");
  });
  it("a length from an hour up has its hours", () => {
    expect(fmtMinSec(151)).toBe("2:31");
    expect(fmtMinSec(4512)).toBe("1:15:12");
  });
  it("an analysis still running never reads 100%", () => {
    expect(mapState({ ...ready(), status: "running", progress: 0.996 }, { masterSet: true, engineLost: false, masterOffline: false }).pct).toBe(99);
  });
});

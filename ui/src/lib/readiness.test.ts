// @vitest-environment node
import { describe, expect, it } from "vitest";
import { cam, job, media, project, rec as playable, sync } from "../test/fixtures";
import { nextStep, readiness } from "./readiness";

const done = { r1: sync("ok") };
/** Footage the app can't play from its own files, so it waits for its preview. */
const rec: typeof playable = (id, over) => playable(id, { media: [{ ...media(`/x/${id}.MOV`), video_codec: "prores" }], ...over });

describe("footage that plays from its own files", () => {
  const making = [job("a", { kind: "proxy", target: "r1", status: "running" })];
  const one = (status: "ok" | "pending") => project({ cameras: [cam("Cam 1", [playable("r1", { proxy_path: null })])], sync: { r1: sync(status) } });

  it("goes on to Sync while its preview is made", () => {
    expect(readiness(one("ok"), making)).toMatchObject({ ready: true, proxyDone: 0, proxyTotal: 1 });
    expect(nextStep(one("ok"), making, 16)).toMatchObject({ enabled: true, title: "Ready: continue to Sync.", body: "Previews are still being made. Until then your original files play." });
  });

  it("still waits for its sync, without the previews' time", () => {
    expect(nextStep(one("pending"), making, 16)).toMatchObject({ enabled: false, title: "Syncing", reason: "Waiting on 1 sync" });
  });

  it("with nothing making its preview, says so", () => {
    expect(nextStep(one("ok"), [], null).action).toBe("restart");
  });
});

describe("readiness", () => {
  it("rule 1: no master", () => {
    const r = readiness(project({ master_audio: null, cameras: [cam("Cam 1", [rec("r1")])] }), []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("Add the music to start syncing");
  });

  it("rule 2: no cameras or no recordings", () => {
    expect(readiness(project(), []).reason.text).toBe("Add a camera and its footage");
    expect(readiness(project({ cameras: [cam("Cam 1", [])] }), []).ready).toBe(false);
  });

  it("rule 3: counts waiting proxies and syncs", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2"), rec("r3")])], sync: { r3: sync("pending") } });
    const r = readiness(p, [job("a", { kind: "proxy", target: "r1" }), job("b", { kind: "sync", target: "r2" }), job("c", { kind: "sync", target: "r3" })]);
    expect(r.reason.text).toBe("Waiting on 1 preview and 3 syncs");
    expect([r.proxyDone, r.syncDone, r.proxyTotal]).toEqual([2, 0, 3]);
  });

  it("is ready when every recording has a preview and a sync result, whatever its status", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1")])], sync: { r1: sync("needs_review") } });
    expect(readiness(p, [])).toMatchObject({ ready: true, reason: { text: "", action: null, note: "" } });
  });

  it("rule 4: failed jobs are named when nothing else is pending", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null })])] });
    const r = readiness(p, [job("j1", { kind: "proxy", target: "r1", status: "failed", error: "ffmpeg" })]);
    expect(r).toMatchObject({ ready: false, failed: 1, failedSkipped: 1, reason: { text: "Every recording failed", action: "jobs", note: "" } });
  });

  it("skips offline recordings without a proxy and says so", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2", { offline: true, proxy_path: null })])], sync: done });
    expect(readiness(p, [])).toMatchObject({ ready: true, skipped: 1, reason: { text: "", note: "1 offline recording skipped" }, proxyTotal: 1 });
  });

  it("never says 0 failed: with nothing running or failed it says nothing is running", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2")], "c1")], sync: { r1: sync("pending") } });
    const r = readiness(p, []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("Nothing is running for 2 recordings. Re-add the files or check the jobs list");
    expect(r.reason.action).toBeNull();
  });

  it("keeps the skipped note apart from a failed reason", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r9", { offline: true, proxy_path: null })], "c1")] });
    const r = readiness(p, [job("j1", { kind: "proxy", target: "r1", status: "failed" })]);
    expect(r.reason).toEqual({ text: "Every recording failed", action: "jobs", note: "1 offline recording skipped" });
  });

  it("is not ready when every recording is offline", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1", { offline: true })], "c1")], sync: { r1: sync("ok") } });
    const r = readiness(p, []);
    expect(r.ready).toBe(false);
    expect(r.reason.text).toBe("All recordings are offline. Connect the drive.");
  });

  it("counts only ok and set-by-hand as synced, and tallies what needs the user", () => {
    const p = project({
      cameras: [cam("Cam 1", [rec("r1"), rec("r2"), rec("r3"), rec("r4")], "c1")],
      sync: { r1: sync("ok"), r2: sync("needs_review"), r3: sync("manual_required"), r4: sync("manual") },
    });
    expect(readiness(p, [])).toMatchObject({ ready: true, syncDone: 2, syncTotal: 4, needsReview: 1, needsOffset: 1 });
  });
});

describe("readiness: failed recordings", () => {
  const two = () => project({ cameras: [cam("Cam 1", [rec("r1", { proxy_path: null }), rec("r2")], "c1")], sync: { r1: sync("pending"), r2: sync("ok") } });
  const failedR1 = job("j1", { kind: "proxy", target: "r1", status: "failed", error: "ffmpeg" });

  it("a failed recording no longer blocks ready; it is skipped and noted", () => {
    const r = readiness(two(), [failedR1]);
    expect(r).toMatchObject({ ready: true, failedSkipped: 1, reason: { text: "", note: "1 failed recording skipped" } });
  });

  it("totals and reviewable count only usable recordings", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2"), rec("r3"), rec("r4")], "c1")], sync: { r1: sync("ok"), r2: sync("ok"), r3: sync("ok"), r4: sync("ok") } });
    const r = readiness(p, [job("j", { kind: "sync", target: "r4", status: "failed" })]);
    expect(r).toMatchObject({ ready: true, proxyDone: 3, proxyTotal: 3, syncDone: 3, syncTotal: 3, failedSkipped: 1, reviewable: 3 });
  });

  it("a failed recording with an ok sync is not counted in reviewable", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2")], "c1")], sync: { r1: sync("ok"), r2: sync("needs_review") } });
    const r = readiness(p, [job("j", { kind: "proxy", target: "r1", status: "failed" })]);
    expect(r).toMatchObject({ reviewable: 1, syncDone: 0, needsReview: 1 });
  });

  it("a newer live job clears the failure", () => {
    const r = readiness(two(), [failedR1, job("j2", { kind: "proxy", target: "r1", status: "queued" })]);
    expect(r).toMatchObject({ ready: false, failedSkipped: 0, reason: { text: "Waiting on 1 preview and 1 sync" } });
  });

  it("a failed sync job counts too, and reviewable adds up what can be listened to", () => {
    const p = project({ cameras: [cam("Cam 1", [rec("r1"), rec("r2"), rec("r3")], "c1")], sync: { r1: sync("pending"), r2: sync("ok"), r3: sync("needs_review") } });
    const r = readiness(p, [job("j", { kind: "sync", target: "r1", status: "failed" })]);
    expect(r).toMatchObject({ ready: true, failedSkipped: 1, reviewable: 2, stuckIds: [] });
  });
});

describe("nextStep", () => {
  const rs = (...recs: ReturnType<typeof rec>[]) => [cam("Cam 1", recs, "c1")];

  it("no master", () => {
    expect(nextStep(project({ master_audio: null, cameras: rs(rec("r1")) }), [], null)).toEqual({
      title: "Add your music.",
      body: "The full-set recording from the mixer or XDJ: WAV, AIFF, FLAC or MP3. Every camera syncs to it.",
      action: "master", secondary: null, enabled: true, reason: "Add the music to start syncing",
    });
  });

  it("no cameras: camera, not master, once master is set", () => {
    for (const p of [project(), project({ cameras: [cam("Cam 1", [])] })]) {
      expect(nextStep(p, [], null)).toMatchObject({
        title: "Add a camera's footage.",
        body: "One per camera you filmed with. Then add its files or its folder.",
        action: "camera", enabled: true,
      });
    }
  });

  it("all offline", () => {
    expect(nextStep(project({ cameras: rs(rec("r1", { offline: true })) }), [], null)).toMatchObject({
      title: "Connect your footage drive.", body: "All recordings are offline.", action: "continue", enabled: false,
      reason: "All recordings are offline. Connect the drive.",
    });
  });

  it("every online recording failed", () => {
    const p = project({ cameras: rs(rec("r1", { proxy_path: null })) });
    expect(nextStep(p, [job("j", { kind: "proxy", target: "r1", status: "failed" })], null)).toMatchObject({
      title: "Every recording failed.", body: "Try them again from the jobs list, or remove them.", action: "continue",
      secondary: { kind: "jobs" }, enabled: false, reason: "Every recording failed",
    });
  });

  it("stuck, with plurals", () => {
    const one = project({ cameras: rs(rec("r1", { proxy_path: null })) });
    expect(nextStep(one, [], null)).toMatchObject({
      title: "1 recording isn't being processed.", body: "Nothing is running for them, so they won't move on their own.",
      action: "restart", secondary: { kind: "jobs" },
    });
    const two = project({ cameras: rs(rec("r1", { proxy_path: null }), rec("r2", { proxy_path: null })) });
    expect(nextStep(two, [], null).title).toBe("2 recordings aren't being processed.");
  });

  it("a stuck recording that later gets a live job is no longer stuck", () => {
    const p = project({ cameras: rs(rec("r1", { proxy_path: null })) });
    const s = nextStep(p, [job("j", { kind: "proxy", target: "r1", status: "running" })], null);
    expect(s.action).toBe("continue");
    expect(s.title).toBe("Making previews");
  });

  it("a batch with one proxy done and another still running is waiting, not stuck", () => {
    // syncs are queued only once every proxy in the batch is done, so r1 has no job of its own yet
    const p = project({ cameras: rs(rec("r1"), rec("r2", { proxy_path: null })) });
    const running = [job("p1", { kind: "proxy", target: "r1", status: "done" }), job("p2", { kind: "proxy", target: "r2", status: "running" })];
    expect(readiness(p, running).stuckIds).toEqual([]);
    expect(nextStep(p, running, null)).toMatchObject({ action: "continue", title: "Making previews", enabled: false });
    // an import still running for another camera also counts; an analysis job does not
    expect(readiness(p, [job("i", { kind: "import", target: "c1", status: "queued" })]).stuckIds).toEqual([]);
    const idle = [job("p1", { kind: "proxy", target: "r1", status: "done" }), job("a", { kind: "analyze", target: "master", status: "running" })];
    expect(readiness(p, idle).stuckIds.sort()).toEqual(["r1", "r2"]);
    expect(nextStep(p, idle, null).action).toBe("restart");
  });

  it("master offline: says to connect its drive before stuck or waiting", () => {
    const p = project({ master_offline: true, master_drive_away: true, cameras: rs(rec("r1"), rec("r2", { proxy_path: null })) });
    const expected = {
      title: "Connect the drive with your music.", body: "Syncing waits until BoothSync can read the music.",
      action: "continue", secondary: null, enabled: false, reason: "The music is offline",
    };
    expect(nextStep(p, [], null)).toEqual(expected);
    expect(nextStep(p, [job("j", { kind: "proxy", target: "r2" })], null)).toEqual(expected);
    // once everything is synced the master's drive is not in the way of Continue
    const done2 = project({ master_offline: true, master_drive_away: true, cameras: rs(rec("r1")), sync: { r1: sync("ok") } });
    expect(nextStep(done2, [], null).enabled).toBe(true);
  });

  it("files gone from a drive that is there: locate them, not connect a drive", () => {
    const gone = { offline: true, missing: ["/x/a.MP4"] };
    const all = project({ cameras: rs(rec("r1", gone)), sync: { r1: sync("ok") } });
    expect(nextStep(all, [], null)).toMatchObject({ title: "Locate your footage.", body: "All recordings were moved or deleted.", enabled: false });
    expect(readiness(all, []).reason.text).toBe("All recordings were moved or deleted.");
    // one of them is on a drive that is away: connecting it helps
    expect(nextStep(project({ cameras: rs(rec("r1", gone), rec("r2", { offline: true, missing: ["/y/b.MP4"], drive_away: true })) }), [], null).title).toBe("Connect your footage drive.");
    expect(nextStep(project({ master_offline: true, cameras: rs(rec("r1")) }), [], null)).toMatchObject({ title: "Locate your music.", reason: "The music was moved or deleted" });
  });

  it("ignores a failed job of a removed recording", () => {
    const p = project({ cameras: rs(rec("r1")), sync: { r1: sync("ok") } });
    const r = readiness(p, [job("j", { kind: "proxy", target: "gone", status: "failed" })]);
    expect(r).toMatchObject({ ready: true, failed: 0, failedSkipped: 0 });
  });

  it("waiting: one short fact (what runs now · the time left), the counts in the reason", () => {
    const p = project({ cameras: rs(rec("r1", { proxy_path: null }), rec("r2", { proxy_path: null }), rec("r3", { proxy_path: null })) });
    const jobs = ["r1", "r2", "r3"].map((t) => job(`j${t}`, { kind: "proxy", target: t }));
    expect(nextStep(p, jobs, 4)).toEqual({
      title: "Making previews · 4 min left", body: "3 recordings to go.",
      action: "continue", secondary: null, enabled: false, reason: "Waiting on 3 previews and 3 syncs",
    });
    expect(nextStep(p, jobs, 1).title).toBe("Making previews · 1 min left");
    expect(nextStep(p, jobs, 0).title).toBe("Making previews · less than a minute left");
    expect(nextStep(p, jobs, null).title).toBe("Making previews");
    // every proxy done, the syncs still to run
    const syncing = project({ cameras: rs(rec("r1"), rec("r2")), sync: { r1: sync("pending"), r2: sync("pending") } });
    expect(nextStep(syncing, [job("s", { kind: "sync", target: "r1", status: "running" })], 2).title).toBe("Syncing · 2 min left");
    const one = project({ cameras: rs(rec("r1", { proxy_path: null })) });
    expect(nextStep(one, [jobs[0]], null).body).toBe("1 recording to go.");
  });

  it("waiting with some already done offers to review them", () => {
    const p = project({ cameras: rs(rec("r1"), rec("r2", { proxy_path: null })), sync: { r1: sync("ok"), r2: sync("pending") } });
    expect(nextStep(p, [job("j", { kind: "proxy", target: "r2" })], null)).toMatchObject({
      body: "1 recording to go. You can start listening to the 1 that are done.",
      secondary: { kind: "review", count: 1 }, enabled: false,
    });
  });

  it("ready, with and without skipped failures", () => {
    const p = project({ cameras: rs(rec("r1"), rec("r2")), sync: { r1: sync("ok"), r2: sync("ok") } });
    expect(nextStep(p, [], null)).toEqual({
      title: "Ready: continue to Sync.", body: "Every recording has a preview and a sync. Next, listen to anything that needs it.",
      action: "continue", secondary: null, enabled: true, reason: "",
    });
    const f = (id: string) => job(`f${id}`, { kind: "sync", target: id, status: "failed" });
    expect(nextStep(p, [f("r2")], null)).toMatchObject({
      body: "1 failed recording will be skipped. Try it again or remove it, below.", secondary: { kind: "jobs" }, enabled: true,
    });
    expect(nextStep(p, [f("r1"), f("r2")], null).title).toBe("Every recording failed.");
    const p3 = project({ cameras: rs(rec("r1"), rec("r2"), rec("r3")), sync: { r1: sync("ok"), r2: sync("ok"), r3: sync("ok") } });
    expect(nextStep(p3, [f("r2"), f("r3")], null).body).toBe("2 failed recordings will be skipped. Try them again or remove them, below.");
  });
});

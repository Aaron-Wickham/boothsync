import { afterEach, describe, expect, it, vi } from "vitest";
import { quiet } from "../test/quiet";
import { api, ApiError, colourApi, exportsApi, isAborted, onProjectRemoved, ownChanges, previewLook, removeProject, savePoster, setTimeoutsForTest, subscribe, TIMEOUTS, withAbort } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setTimeoutsForTest(null);
});

describe("api errors", () => {
  it("throws ApiError parsed from the JSON body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "picker_failed", detail: "boom" }), { status: 500 })));
    const err = await api.pick("folder").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, code: "picker_failed", detail: "boom" });
  });

  it("maps a network failure to status 0", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("failed")));
    await expect(api.listProjects()).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("a gateway's own 502 (no engine behind it) is the same network failure, never a raw \"Bad Gateway\"", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 502, statusText: "Bad Gateway" })));
    await expect(api.listProjects()).rejects.toMatchObject({ status: 0, code: "network" });
    // an engine answer with that status keeps its own code and words
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "busy", detail: "later" }), { status: 503 })));
    await expect(api.listProjects()).rejects.toMatchObject({ status: 503, code: "busy", detail: "later" });
  });
});

it("Motion's presets: applied to the set or to one clip, saved, renamed and deleted app-wide", async () => {
  const fetchMock = vi.fn().mockImplementation(async () => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await api.applyMotionPreset("p1", { preset_id: "club", clear_overrides: true });
  await api.clipEdit("p1", "k1").applyMotionPreset({ preset_id: "still" });
  await api.saveMotionPreset("Friday", { on: true, intensity: 50 });
  await api.renameMotionPreset("user-1", "Peak");
  await api.deleteMotionPreset("user-1");
  const sent = fetchMock.mock.calls.map(([url, init]) => [init.method, new URL(String(url), "http://x").pathname, init.body && JSON.parse(init.body)]);
  expect(sent).toEqual([
    ["POST", "/api/projects/p1/edit/effects/preset", { preset_id: "club", clear_overrides: true }],
    ["POST", "/api/projects/p1/clips/k1/edit/effects/preset", { preset_id: "still" }],
    ["POST", "/api/motion/presets", { name: "Friday", setting: { on: true, intensity: 50 } }],
    ["PATCH", "/api/motion/presets/user-1", { name: "Peak" }],
    ["DELETE", "/api/motion/presets/user-1", undefined],
  ]);
});

describe("getEnvelope", () => {
  it("requests the beat envelope for a window and returns its values", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ values: [0, 0.5, 1] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const res = await api.getEnvelope("p1", "rec 1", 1.5, 2.5, 3);
    expect(res).toEqual({ values: [0, 0.5, 1] });
    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://x");
    expect(url.pathname).toBe("/api/projects/p1/envelope");
    expect(Object.fromEntries(url.searchParams)).toEqual({ source: "rec 1", start: "1.5", end: "2.5", points: "3" });
  });
});

describe("waveform", () => {
  it("asks for bands only when told to", async () => {
    const body = { peaks: [0, 1], bands: { low: [1], mid: [0.5], high: [0] } };
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api.waveform("p1", "master", 0, 2, 1, { bands: true })).toEqual(body);
    const banded = new URL(String(fetchMock.mock.calls[0][0]), "http://x");
    expect(banded.pathname).toBe("/api/projects/p1/waveform");
    expect(Object.fromEntries(banded.searchParams)).toEqual({ source: "master", start: "0", end: "2", points: "1", bands: "1" });
    await api.waveform("p1", "master", 0, 2);
    const plain = new URL(String(fetchMock.mock.calls[1][0]), "http://x");
    expect(plain.searchParams.has("bands")).toBe(false);
    expect(plain.searchParams.get("points")).toBe("1000");
  });
});

describe("music analysis", () => {
  it("GETs the analysis view and POSTs a re-run", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "pending", detail: "no_master" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "a1", kind: "analyze", status: "queued" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api.getAnalysis("p 1")).toEqual({ status: "pending", detail: "no_master" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/projects/p%201/analysis");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET" });
    expect(await api.reanalyze("p1")).toMatchObject({ id: "a1", kind: "analyze" });
    expect(fetchMock.mock.calls[1][0]).toBe("/api/projects/p1/analysis");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST" });
  });

  it("a re-run while one runs is a 409 analysis_running", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "analysis_running" }), { status: 409 })));
    await expect(api.reanalyze("p1")).rejects.toMatchObject({ status: 409, code: "analysis_running" });
  });
});

describe("song map edits", () => {
  it("PATCHes override ops and DELETEs the stem cache", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "ready" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ deleted: true, freed_bytes: 10 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api.patchOverrides("p1", [{ op: "add_drop", t: 4 }])).toEqual({ status: "ready" });
    expect(fetchMock.mock.calls[0][0]).toBe("/api/projects/p1/analysis/overrides");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ ops: [{ op: "add_drop", t: 4 }] }) });
    expect(await api.deleteStems("p1")).toEqual({ deleted: true, freed_bytes: 10 });
    expect(fetchMock.mock.calls[1]).toEqual(["/api/projects/p1/analysis/stems", expect.objectContaining({ method: "DELETE" })]);
  });

  it("a rejected op is a 400 invalid_op with the engine detail", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "invalid_op", index: 0, detail: "no drop at 1:00.0" }), { status: 400 })));
    await expect(api.patchOverrides("p1", [{ op: "remove_drop", t: 60 }])).rejects.toMatchObject({ status: 400, code: "invalid_op", detail: "no drop at 1:00.0" });
  });
});

describe("subscribe", () => {
  it("emits reconnected on every open and reconnects after 1 s", () => {
    vi.useFakeTimers();
    const socks: { onopen?: () => void; onclose?: () => void; close: () => void }[] = [];
    vi.stubGlobal("WebSocket", function () {
      const s = { close: vi.fn() };
      socks.push(s);
      return s;
    });
    const events: string[] = [];
    const stop = subscribe((e) => events.push(e.type));
    socks[0].onopen?.();
    socks[0].onclose?.();
    vi.advanceTimersByTime(999);
    expect(socks).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(socks).toHaveLength(2);
    socks[1].onopen?.();
    expect(events).toEqual(["reconnected", "disconnected", "reconnected"]);
    stop();
  });

  const oneSocket = () => {
    const socks: { onmessage?: (m: { data: string }) => void; onclose?: () => void; close: () => void }[] = [];
    vi.stubGlobal("WebSocket", function () {
      const s = { close: vi.fn() };
      socks.push(s);
      return s;
    });
    return socks;
  };

  it("stays closed after unsubscribing: no reconnect, no event", () => {
    vi.useFakeTimers();
    const socks = oneSocket();
    const onEvent = vi.fn();
    const stop = subscribe(onEvent);
    stop();
    expect(socks[0].close).toHaveBeenCalled();
    socks[0].onclose?.();
    vi.advanceTimersByTime(5000);
    expect(socks).toHaveLength(1);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("a malformed message is skipped, and the next one still arrives", () => {
    const socks = oneSocket();
    const onEvent = vi.fn();
    const stop = subscribe(onEvent);
    expect(() => socks[0].onmessage!({ data: "{not json" })).not.toThrow();
    expect(onEvent).not.toHaveBeenCalled();
    socks[0].onmessage!({ data: '{"type":"exports_changed"}' });
    expect(onEvent).toHaveBeenCalledWith({ type: "exports_changed" });
    stop();
  });

  it("a listener that throws is written to the console with the event's name, and the socket goes on", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const socks = oneSocket();
    const boom = new Error("boom");
    const stop = subscribe(() => {
      throw boom;
    });
    expect(() => socks[0].onmessage!({ data: '{"type":"exports_changed"}' })).not.toThrow();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("exports_changed"), boom);
    stop();
    log.mockRestore();
  });
});

describe("job and sync endpoints", () => {
  function stubFetch() {
    const f = vi.fn().mockImplementation(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", f);
    return f;
  }
  it("calls the engine routes added in task 10b", async () => {
    const f = stubFetch();
    await api.cancelJob("j1");
    await api.retryJob("j1");
    await api.acceptSync("p1", "r1");
    await api.unacceptSync("p1", "r1");
    await api.resyncOne("p1", "r1");
    await api.setColor("p1", "r1", "gp_log");
    const calls = f.mock.calls.map(([url, init]) => [init.method, url, init.body]);
    expect(calls).toEqual([
      ["POST", "/api/jobs/j1/cancel", undefined],
      ["POST", "/api/jobs/j1/retry", undefined],
      ["POST", "/api/projects/p1/sync/r1/accept", undefined],
      ["POST", "/api/projects/p1/sync/r1/unaccept", undefined],
      ["POST", "/api/projects/p1/sync/r1", undefined],
      ["PUT", "/api/projects/p1/recordings/r1/color", JSON.stringify({ profile: "gp_log" })],
    ]);
  });
});

describe("edit", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  it("GETs the edit, POSTs generate, PATCHes settings and shot ops", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(ok({ status: "none" })));
    vi.stubGlobal("fetch", fetchMock);
    await api.getEdit("p 1");
    await api.generateEdit("p1", { reroll: { start: 1, end: 2 }, keep_seed: true });
    await api.generateEdit("p1");
    await api.patchEditSettings("p1", { energy: 2 });
    await api.patchShots("p1", [{ op: "lock", start: 0, end: 5 }]);
    const calls = fetchMock.mock.calls.map(([u, i]) => [i.method, u, i.body]);
    expect(calls).toEqual([
      ["GET", "/api/projects/p%201/edit", undefined],
      ["POST", "/api/projects/p1/edit/generate", JSON.stringify({ reroll: { start: 1, end: 2 }, keep_seed: true })],
      ["POST", "/api/projects/p1/edit/generate", "{}"],
      ["PATCH", "/api/projects/p1/edit/settings", JSON.stringify({ energy: 2 })],
      ["PATCH", "/api/projects/p1/edit/shots", JSON.stringify({ ops: [{ op: "lock", start: 0, end: 5 }] })],
    ]);
  });

  it("maps invalid_op (with its index) and the 409s", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "invalid_op", index: 1, detail: "set_camera: unknown camera" }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "no_edit" }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "edit_unreadable", detail: "The saved edit couldn't be read." }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.patchShots("p1", [])).rejects.toMatchObject({ status: 400, code: "invalid_op", detail: "set_camera: unknown camera" });
    await expect(api.generateEdit("p1", { reroll: "all" })).rejects.toMatchObject({ status: 409, code: "no_edit" });
    await expect(api.patchShots("p1", [])).rejects.toMatchObject({ status: 409, code: "edit_unreadable" });
  });
});

describe("effects, defaults and clips", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  it("PATCHes effects, POSTs defaults, GETs and PATCHes clips", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(ok({})));
    vi.stubGlobal("fetch", fetchMock);
    await api.patchEffects("p 1", { motion: { on: true, intensity: 80 } });
    await api.saveDefaultsFromProject("p 1");
    await api.getClips("p 1");
    await api.patchClips("p1", [{ op: "add_drop", t: 12 }, { op: "rename", id: "a", name: null }]);
    const calls = fetchMock.mock.calls.map(([u, i]) => [i.method, u, i.body]);
    expect(calls).toEqual([
      ["PATCH", "/api/projects/p%201/edit/effects", JSON.stringify({ motion: { on: true, intensity: 80 } })],
      ["POST", "/api/defaults/from-project/p%201", undefined],
      ["GET", "/api/projects/p%201/clips", undefined],
      ["PATCH", "/api/projects/p1/clips", JSON.stringify({ ops: [{ op: "add_drop", t: 12 }, { op: "rename", id: "a", name: null }] })],
    ]);
  });

  it("maps clip errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: "invalid_op", index: 0, detail: "Use a name of 1 to 80 characters." }), { status: 400 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: "no_analysis", detail: "Wait for the music analysis to finish, then try again." }), { status: 409 })),
    );
    await expect(api.patchClips("p1", [])).rejects.toMatchObject({ status: 400, code: "invalid_op" });
    await expect(api.patchClips("p1", [])).rejects.toMatchObject({ status: 409, code: "no_analysis" });
  });
});

describe("recording remove and process", () => {
  it("deletes a recording and processes one", async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response("[]", { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);
    await api.deleteRecording("p1", "r/1");
    await api.processRecording("p1", "r1");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/projects/p1/recordings/r%2F1");
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/projects/p1/recordings/r1/process");
    expect(fetchMock.mock.calls[1][1].method).toBe("POST");
  });
});

describe("export", () => {
  it("reveal POSTs the path and takes a 204 with no body; its errors carry the engine's code and detail", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.revealExport("p1", "/x/exports/a.xml")).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/projects/p1/export/reveal");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", body: JSON.stringify({ path: "/x/exports/a.xml" }) });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "not_found", detail: "That file is gone." }), { status: 404 }));
    await expect(api.revealExport("p1", "/x/exports/a.xml")).rejects.toMatchObject({ status: 404, code: "not_found", detail: "That file is gone." });
    fetchMock.mockRejectedValueOnce(new TypeError("failed"));
    await expect(api.revealExport("p1", "/x")).rejects.toMatchObject({ status: 0, code: "network" });
  });

  it("a queued video's Show in Finder takes a 204 with no body", async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", f);
    await expect(exportsApi.reveal("x1")).resolves.toBeUndefined();
    expect(f.mock.calls[0][0]).toBe("/api/exports/x1/reveal");
  });

  it("saving a poster says what to do when the file is there", async () => {
    const f = vi.fn().mockImplementation(async () => new Response('{"path":"/x.jpg"}', { status: 200 }));
    vi.stubGlobal("fetch", f);
    await savePoster("p1", "replace");
    await savePoster("p1", "ask", "k1");
    expect(f.mock.calls.map((c) => JSON.parse(c[1].body))).toEqual([{ exists: "replace" }, { exists: "ask", clip_id: "k1" }]);
  });

  it("POSTs the export, asking first when the file is there, and answers its result", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: "/e/a.xml", warnings: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api.exportPremiere("p1")).toEqual({ path: "/e/a.xml", warnings: [] });
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", body: JSON.stringify({ exists: "ask" }) });
  });
});

describe("request timeouts and aborts (U6)", () => {
  /** a fetch that never answers, but honours its signal like the browser's */
  const hangingFetch = () =>
    vi.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        const s = init?.signal;
        if (!s) return;
        const fail = () => rej(s.reason ?? new DOMException("aborted", "AbortError"));
        if (s.aborted) fail();
        else s.addEventListener("abort", fail);
      }),
    );

  it("every request carries a signal", async () => {
    const f = vi.fn().mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", f);
    await api.getProject("p1");
    await api.patchShots("p1", []);
    expect(f.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(f.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("the native picker waits for the person: no timeout", async () => {
    const f = vi.fn().mockImplementation(() => Promise.resolve(new Response('{"paths":[]}', { status: 200 })));
    vi.stubGlobal("fetch", f);
    await api.pick("folder");
    expect(f.mock.calls[0][1].signal).toBeUndefined();
  });

  it("a read that never answers fails as a timeout, saying it was a read", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    setTimeoutsForTest({ read: 20, change: 40, long: 60 });
    const err = await api.getProject("p1").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, code: "timeout", detail: "read" });
  });

  it("a change that never answers fails as a timeout, saying it was a change", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    setTimeoutsForTest({ read: 20, change: 20, long: 20 });
    await expect(api.patchShots("p1", [])).rejects.toMatchObject({ status: 0, code: "timeout", detail: "change" });
    await expect(api.exportPremiere("p1")).rejects.toMatchObject({ code: "timeout", detail: "change" });
  });

  it("reads and long jobs get different limits", () => {
    expect(TIMEOUTS.read).toBeLessThan(TIMEOUTS.change);
    expect(TIMEOUTS.change).toBeLessThan(TIMEOUTS.long);
  });

  it("withAbort cancels the reads made inside it, and only those", async () => {
    const f = hangingFetch();
    vi.stubGlobal("fetch", f);
    setTimeoutsForTest({ read: 5000, change: 5000, long: 5000 });
    const ctl = new AbortController();
    const read = withAbort(ctl.signal, () => api.getEdit("p1")).catch((e) => e);
    ctl.abort();
    expect(await read).toMatchObject({ status: 0, code: "aborted" });
    expect(isAborted(await read)).toBe(true);
    // a change made inside the scope is not cancelled by it
    const ctl2 = new AbortController();
    let settled = false;
    void withAbort(ctl2.signal, () => api.patchShots("p1", [])).catch(() => (settled = true));
    ctl2.abort();
    await quiet();
    expect(settled).toBe(false);
  });

  it("a body that stalls after the headers is a timeout too, not a raw DOMException", async () => {
    setTimeoutsForTest({ read: 20, change: 20, long: 20 });
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init?: RequestInit) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise((_r, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason))),
        } as unknown as Response),
      ),
    );
    await expect(api.getProject("p1")).rejects.toMatchObject({ code: "timeout" });
  });

  it("so is a color draft's, a picked color's and a Look preview's", async () => {
    setTimeoutsForTest({ read: 20, change: 20, long: 20 });
    vi.stubGlobal(
      "fetch",
      vi.fn((_u: string, init?: RequestInit) => {
        const stall = () => new Promise((_r, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason)));
        return Promise.resolve({ ok: true, status: 200, json: stall, arrayBuffer: stall } as unknown as Response);
      }),
    );
    const d = {} as Parameters<typeof colourApi.draft>[1];
    for (const call of [colourApi.draft("p1", d), colourApi.pick("p1", { ...d, rgb: [0, 0, 0] }), previewLook("p1", 0, 1, {} as Parameters<typeof previewLook>[3])]) {
      const err = await call.catch((e) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect(err).toMatchObject({ code: "timeout", detail: "change" });
    }
  });
});

describe("what the request core tells the hooks", () => {
  it("removing a project announces it once the engine has; removing a recording or a failed removal doesn't", async () => {
    const seen: string[] = [];
    const stop = onProjectRemoved((id) => seen.push(id));
    const ok = () => Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal("fetch", vi.fn().mockImplementation(ok));
    await api.deleteRecording("p 1", "r1");
    await api.deleteCamera("p 1", "c1");
    expect(seen).toEqual([]);
    await removeProject("p 1");
    expect(seen).toEqual(["p 1"]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"nope"}', { status: 500 })));
    await removeProject("p2").catch(() => {});
    expect(seen).toEqual(["p 1"]);
    stop();
  });

  it("removing a project drops this Mac's stored keys for it", async () => {
    await import("../lib/storage");
    localStorage.setItem("boothsync:view:gone", "cuts");
    localStorage.setItem("boothsync:view:kept", "cuts");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"folder":"/x"}', { status: 200 })));
    await removeProject("gone");
    expect(localStorage.getItem("boothsync:view:gone")).toBeNull();
    expect(localStorage.getItem("boothsync:view:kept")).toBe("cuts");
  });

  it("counts this window's changes to a project while they are out, and when the last settled", async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    expect(ownChanges("px")).toEqual({ out: 0, settledAt: null });
    const done = api.patchShots("px", []);
    expect(ownChanges("px").out).toBe(1);
    answer(new Response("{}", { status: 200 }));
    await done;
    expect(ownChanges("px").out).toBe(0);
    expect(typeof ownChanges("px").settledAt).toBe("number");
    // a read is not a change
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
    const before = ownChanges("px").settledAt;
    await api.getProject("px");
    expect(ownChanges("px").settledAt).toBe(before);
  });
});

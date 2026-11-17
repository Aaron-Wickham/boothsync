import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, subscribe } from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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
    await api.resyncOne("p1", "r1");
    await api.setColor("p1", "r1", "gp_log");
    const calls = f.mock.calls.map(([url, init]) => [init.method, url, init.body]);
    expect(calls).toEqual([
      ["POST", "/api/jobs/j1/cancel", undefined],
      ["POST", "/api/jobs/j1/retry", undefined],
      ["POST", "/api/projects/p1/sync/r1/accept", undefined],
      ["POST", "/api/projects/p1/sync/r1", undefined],
      ["PUT", "/api/projects/p1/recordings/r1/color", JSON.stringify({ profile: "gp_log" })],
    ]);
  });
});

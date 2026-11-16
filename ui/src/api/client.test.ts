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
    expect(events).toEqual(["reconnected", "reconnected"]);
    stop();
  });
});

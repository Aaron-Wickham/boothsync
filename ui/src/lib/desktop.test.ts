import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { desktop } from "./desktop";

describe("desktop bridge", () => {
  afterEach(() => {
    delete window.boothsync;
    vi.restoreAllMocks();
  });
  it("is null in a browser, where the picker goes through the engine", async () => {
    expect(desktop()).toBeNull();
    const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ paths: ["/x"] }), { status: 200 }));
    await expect(api.pick("tracks")).resolves.toEqual({ paths: ["/x"] });
    expect(f).toHaveBeenCalledWith("/api/system/pick", expect.objectContaining({ method: "POST" }));
  });
  it("in the app, the picker is Finder's own", async () => {
    const pick = vi.fn().mockResolvedValue({ paths: ["/Users/me/a.mp3"] });
    window.boothsync = { isApp: true, version: async () => "0.1.0", pick, pathForFile: () => "", notify: vi.fn() };
    const f = vi.spyOn(globalThis, "fetch");
    await expect(api.pick("tracks")).resolves.toEqual({ paths: ["/Users/me/a.mp3"] });
    expect(pick).toHaveBeenCalledWith("tracks");
    expect(f).not.toHaveBeenCalled();
  });
});

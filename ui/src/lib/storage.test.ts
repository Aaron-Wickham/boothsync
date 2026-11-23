import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushStorage, forgetProject, PROJECT_KEYS, readStored, SETTLE_MS, writeNow, writeSoon } from "./storage";

beforeEach(() => {
  flushStorage();
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("storage that a drag writes (U5)", () => {
  it("a drag's sixty writes a second are one write, of the last value, once it settles", () => {
    const set = vi.spyOn(Storage.prototype, "setItem");
    for (let w = 300; w < 360; w++) writeSoon("multicut:layout:cuts", { sideW: w });
    expect(set).not.toHaveBeenCalled();
    expect(readStored("multicut:layout:cuts")).toEqual({ sideW: 359 }); // read back at once all the same
    vi.advanceTimersByTime(SETTLE_MS);
    expect(set).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("multicut:layout:cuts")!)).toEqual({ sideW: 359 });
  });

  it("a value still waiting is written when the page is hidden or closed", () => {
    writeSoon("multicut:lanes", { scale: 1.2 });
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem("multicut:lanes")!)).toEqual({ scale: 1.2 });
  });

  it("a click writes at once and wins over a waiting value", () => {
    writeSoon("k", { a: 1 });
    writeNow("k", { a: 2 });
    vi.advanceTimersByTime(SETTLE_MS);
    expect(JSON.parse(localStorage.getItem("k")!)).toEqual({ a: 2 });
    writeNow("k", null);
    expect(localStorage.getItem("k")).toBeNull();
  });

  it("works when storage throws", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    writeSoon("k", 1);
    expect(() => vi.advanceTimersByTime(SETTLE_MS)).not.toThrow();
    expect(() => writeNow("k", 2)).not.toThrow();
  });
});

describe("forgetProject", () => {
  it("removes every per-project key of that project and leaves the others", () => {
    for (const p of PROJECT_KEYS) {
      localStorage.setItem(`${p}p1`, "1");
      localStorage.setItem(`${p}p2`, "1");
    }
    localStorage.setItem("multicut:lanes", "{}");
    forgetProject("p1");
    for (const p of PROJECT_KEYS) {
      expect(localStorage.getItem(`${p}p1`)).toBeNull();
      expect(localStorage.getItem(`${p}p2`)).toBe("1");
    }
    expect(localStorage.getItem("multicut:lanes")).toBe("{}");
  });

  it("covers the keys the screens write per project", async () => {
    // if a screen adds a per-project key, it belongs in PROJECT_KEYS
    const fs = await import("node:fs");
    const read = (f: string) => fs.readFileSync(new URL(f, import.meta.url), "utf8");
    const sources = ["../screens/TimelineScreen.tsx", "../screens/ImportScreen.tsx", "../components/CameraCard.tsx"].map(read).join("\n");
    const found = [...sources.matchAll(/`((?:setcut|multicut):[a-z-]+:)\$\{projectId\}`/g)].map((m) => m[1]);
    expect(found.length).toBeGreaterThan(0);
    for (const k of found) expect(PROJECT_KEYS).toContain(k);
  });
});

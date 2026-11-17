import { describe, expect, it } from "vitest";
import type { Clip } from "../api/types";
import { applyClipOpsOptimistic, cleanClipName, CLIP_NAME_MAX, toRecord } from "./clips";

const clip = (id: string, o: Partial<Clip> = {}): Clip => ({
  id, start: 10, end: 50, name: "Set · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Set",
  drop_n: 1, bars: 24, drop_missing: false, drop_t: 20, created_at: "2026-01-01T00:00:00Z", ...o,
});

describe("toRecord", () => {
  it("sends an automatic name back as null and keeps the stored fields", () => {
    expect(toRecord(clip("a"))).toEqual({ id: "a", start: 10, end: 50, name: null, source: "drop", drop_t: 20, created_at: "2026-01-01T00:00:00Z" });
    expect(toRecord(clip("b", { auto_name: false, name: "Peak", source: "span", drop_t: null })).name).toBe("Peak");
  });
});

describe("cleanClipName", () => {
  it("trims, makes blank mean automatic, and refuses over 80 characters", () => {
    expect(cleanClipName("  Peak ")).toEqual({ name: "Peak" });
    expect(cleanClipName("   ")).toEqual({ name: null });
    expect(cleanClipName("x".repeat(CLIP_NAME_MAX))).not.toBeNull();
    expect(cleanClipName("x".repeat(CLIP_NAME_MAX + 1))).toBeNull();
  });
});

describe("applyClipOpsOptimistic", () => {
  const bank = [clip("a"), clip("b", { start: 60, end: 90, source: "span", auto_name: false, name: "Range", drop_t: null })];
  it("renames and removes", () => {
    const r = applyClipOpsOptimistic(bank, [{ op: "rename", id: "a", name: "Peak" }, { op: "remove", id: "b" }]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: "a", name: "Peak", auto_name: false });
  });
  it("a blank rename marks a drop clip automatic again and leaves a range clip named", () => {
    expect(applyClipOpsOptimistic(bank, [{ op: "rename", id: "a", name: null }])[0].auto_name).toBe(true);
    expect(applyClipOpsOptimistic(bank, [{ op: "rename", id: "b", name: null }])[1].auto_name).toBe(false);
  });
  it("leaves adds for the engine's answer", () => {
    expect(applyClipOpsOptimistic(bank, [{ op: "add_drop", t: 5 }])).toBe(bank);
  });
});

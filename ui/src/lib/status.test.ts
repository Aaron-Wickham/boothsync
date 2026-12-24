import { describe, expect, it } from "vitest";
import type { SyncResult } from "../api/types";
import { attentionOrder, importStatusLabel, needsAttention, statusClass, statusLabel, syncStatusLabel } from "./status";

const res = (status: SyncResult["status"], confidence = 0.9): SyncResult => ({
  offset_s: 0, drift_ppm: 0, confidence, status, windows: [], nudge_s: 0, reasons: [], decision_rev: 0, accepted_overlaps: [],
});

describe("status labels and classes", () => {
  it("uses the DESIGN.md labels", () => {
    expect(statusLabel("ok")).toBe("Synced");
    expect(statusLabel("needs_review")).toBe("Needs review");
    expect(statusLabel("manual_required")).toBe("Needs offset");
    expect(statusLabel("manual")).toBe("Set by hand");
    expect(statusLabel("pending")).toBe("Not synced");
    expect(statusLabel("offline")).toBe("Offline");
    expect(statusLabel("running")).toBe("Running");
    expect(statusLabel("failed")).toBe("Failed");
  });
  it("Import says Needs a listen and Line up by hand; everything else reads as statusLabel", () => {
    expect(importStatusLabel("needs_review")).toBe("Needs a listen");
    expect(importStatusLabel("manual_required")).toBe("Line up by hand");
    for (const st of ["ok", "manual", "pending", "offline", "running", "failed"] as const) {
      expect(importStatusLabel(st)).toBe(statusLabel(st));
    }
  });
  it("maps to badge colour classes", () => {
    expect(statusClass("ok")).toBe("ok");
    expect(statusClass("manual")).toBe("ok");
    expect(statusClass("needs_review")).toBe("review");
    expect(statusClass("manual_required")).toBe("manual");
    expect(statusClass("pending")).toBe("offline");
    expect(statusClass("offline")).toBe("offline");
    expect(statusClass("running")).toBe("running");
    expect(statusClass("failed")).toBe("failed");
  });
});

describe("needsAttention", () => {
  it("flags review, manual_required and failed", () => {
    expect(needsAttention(res("needs_review"))).toBe(true);
    expect(needsAttention(res("manual_required"))).toBe(true);
    expect(needsAttention(res("ok"))).toBe(false);
    expect(needsAttention(res("manual"))).toBe(false);
    expect(needsAttention(res("pending"))).toBe(false);
    expect(needsAttention(undefined)).toBe(false);
  });
  it("counts a failed sync job as attention", () => {
    expect(needsAttention(res("pending"), true)).toBe(true);
  });
});

describe("attentionOrder", () => {
  it("sorts manual_required, review, failed/pending, manual, ok by lowest confidence", () => {
    const items = [
      { id: "ok-hi", r: res("ok", 0.95) },
      { id: "ok-lo", r: res("ok", 0.6) },
      { id: "man", r: res("manual", 1) },
      { id: "pend", r: res("pending", 0) },
      { id: "rev-hi", r: res("needs_review", 0.5) },
      { id: "rev-lo", r: res("needs_review", 0.3) },
      { id: "req", r: res("manual_required", 0.1) },
      { id: "failed", r: res("pending", 0), failed: true },
    ];
    items.sort((a, b) => attentionOrder(a.r, b.r, a.failed, b.failed));
    expect(items.map((i) => i.id)).toEqual(["req", "rev-lo", "rev-hi", "failed", "pend", "man", "ok-lo", "ok-hi"]);
  });
  it("treats a missing result as pending", () => {
    expect(attentionOrder(undefined, res("ok"))).toBeLessThan(0);
  });
});

describe("syncStatusLabel", () => {
  it("uses the Sync screen words", () => {
    expect(syncStatusLabel("needs_review")).toBe("Needs a listen");
    expect(syncStatusLabel("manual_required")).toBe("Line up by hand");
    expect(syncStatusLabel("running")).toBe("Syncing…");
    expect(syncStatusLabel("failed")).toBe("Sync failed");
    expect(syncStatusLabel("pending")).toBe("Not synced");
    expect(syncStatusLabel("ok")).toBe("Synced");
    expect(syncStatusLabel("manual")).toBe("Set by hand");
    expect(syncStatusLabel("offline")).toBe("Offline");
  });
});

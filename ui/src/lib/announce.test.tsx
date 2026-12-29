import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExportItem, Job } from "../api/types";
import { job, project } from "../test/fixtures";
import { useAnnouncements, useSavedElsewhere, useClaimAnnouncements } from "./announce";

const notify = vi.fn(async () => {});
beforeEach(() => {
  notify.mockClear();
  window.boothsync = { isApp: true, version: async () => "1", pick: vi.fn(), pathForFile: () => "", notify } as unknown as typeof window.boothsync;
});
afterEach(() => void delete window.boothsync);

/** The jobs as they were, then as they are now; what is read out. */
function goes(before: Job[], after: Job[], claim = false): string {
  const set = project({ name: "Friday" });
  const { result, rerender } = renderHook(
    ({ jobs }) => {
      if (claim) useClaimAnnouncements("analyze");
      return useAnnouncements(jobs, set);
    },
    { initialProps: { jobs: before } },
  );
  rerender({ jobs: after });
  return result.current;
}
const one = (kind: Job["kind"], status: Job["status"], over: Partial<Job> = {}) => job("j1", { kind, status, ...over });

it("the music analysis notifies when it ends, also while a screen says the result itself", () => {
  expect(goes([one("analyze", "running")], [one("analyze", "done")])).toContain("Music analysis done.");
  expect(notify.mock.calls).toEqual([["Music analysis done", "Friday"]]);
  notify.mockClear();
  expect(goes([one("analyze", "running")], [one("analyze", "failed")], true)).toBe("");
  expect(notify.mock.calls).toEqual([["Music analysis failed", "Friday"]]);
});

it("a saved video notifies, and one that couldn't be", () => {
  goes([one("render", "running", { target: "full_set" })], [one("render", "done", { target: "full_set" })]);
  goes([one("render", "running", { target: "audio" })], [one("render", "failed", { target: "audio" })]);
  expect(notify.mock.calls).toEqual([
    ["Video saved", "Friday"],
    ["Couldn't save the sound", "Friday"],
  ]);
});

it("many clips in line notify once, when the last is done; a 10 second test doesn't", () => {
  const next = job("j2", { kind: "render", status: "queued", target: "k2" });
  goes([one("render", "running", { target: "k1" }), next], [one("render", "done", { target: "k1" }), { ...next, status: "running" }]);
  goes([one("render", "running", { target: "test" })], [one("render", "done", { target: "test" })]);
  expect(notify).not.toHaveBeenCalled();
  goes([one("render", "done", { target: "k1" }), { ...next, status: "running" }], [one("render", "done", { target: "k1" }), { ...next, status: "done" }]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("a video of a project that isn't open notifies with that project's name, once its last is saved", () => {
  const item = (id: string, project_id: string, status: ExportItem["status"]) => ({ id, project_id, project_name: `Set ${project_id}`, status }) as ExportItem;
  const { rerender } = renderHook(({ items }) => useSavedElsewhere(items, "p1"), { initialProps: { items: [item("a", "p2", "running"), item("b", "p2", "waiting"), item("c", "p1", "running")] } });
  rerender({ items: [item("a", "p2", "done"), item("b", "p2", "running"), item("c", "p1", "done")] });
  expect(notify).not.toHaveBeenCalled(); // one of p2's is still going, and p1 is open: its jobs say it
  rerender({ items: [item("a", "p2", "done"), item("b", "p2", "done"), item("c", "p1", "done")] });
  expect(notify.mock.calls).toEqual([["Video saved", "Set p2"]]);
  rerender({ items: [item("a", "p2", "done"), item("b", "p2", "done"), item("d", "p3", "running")] });
  rerender({ items: [item("a", "p2", "done"), item("b", "p2", "done"), item("d", "p3", "failed")] });
  expect(notify).toHaveBeenLastCalledWith("Couldn't save the video", "Set p3");
});

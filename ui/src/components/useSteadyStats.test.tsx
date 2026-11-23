import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Job } from "../api/types";
import type { JobStats } from "../lib/jobs";
import { trustedEta, useSteadyStats } from "./useSteadyStats";

const job = (id: string) => ({ id }) as Job;
const stats = (o: Partial<JobStats> & { running?: Job[]; queued?: Job[] }): JobStats => ({
  active: 1,
  pct: 0,
  etaMin: null,
  jobEta: {},
  failed: 0,
  cancelled: 0,
  ...o,
  groups: { running: o.running ?? [], queued: o.queued ?? [], failed: [], cancelled: [], done: [], doneCount: 0 },
});

describe("useSteadyStats", () => {
  it("the overall percent never runs backwards within a batch, and starts again with the next", () => {
    const { result, rerender } = renderHook(({ s }) => useSteadyStats(s), { initialProps: { s: stats({ pct: 23 }) } });
    expect(result.current.pct).toBe(23);
    rerender({ s: stats({ pct: 6, active: 8 }) }); // seven more jobs joined
    expect(result.current.pct).toBe(23);
    rerender({ s: stats({ pct: 40, active: 8 }) });
    expect(result.current.pct).toBe(40);
    rerender({ s: stats({ pct: 100, active: 0 }) });
    rerender({ s: stats({ pct: 3, active: 2 }) });
    expect(result.current.pct).toBe(3);
  });

  it("the ETA waits until every running job has one and nothing is still queued", () => {
    const a = job("a"), b = job("b");
    expect(trustedEta(stats({ etaMin: 1, running: [a, b], jobEta: { a: 1 } }))).toBeNull(); // b just started
    expect(trustedEta(stats({ etaMin: 4, running: [a], queued: [b], jobEta: { a: 4 } }))).toBeNull(); // b is waiting
    expect(trustedEta(stats({ etaMin: 12, running: [a, b], jobEta: { a: 5, b: 12 } }))).toBe(12);
    const { result } = renderHook(() => useSteadyStats(stats({ etaMin: 1, running: [a, b], jobEta: { a: 1 } })));
    expect(result.current.etaMin).toBeNull();
  });
});

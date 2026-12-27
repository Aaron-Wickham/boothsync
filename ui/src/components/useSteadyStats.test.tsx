import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Job } from "../api/types";
import type { JobStats } from "../lib/jobs";
import { useSteadyStats } from "./useSteadyStats";

const stats = (o: Partial<JobStats> & { running?: Job[]; queued?: Job[] }): JobStats => ({
  active: 1,
  pct: 0,
  etaMin: null,
  importMin: null,
  syncMin: null,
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
});

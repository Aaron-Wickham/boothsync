// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Project } from "../api/types";
import { listOrder } from "./syncOrder";

const rec = (id: string, creation_time: string | null = null) => ({ id, media: [{ creation_time }] });
const project = (cameras: { id: string; recordings: ReturnType<typeof rec>[] }[], sync: Record<string, unknown> = {}) => ({ cameras, sync }) as unknown as Project;

describe("listOrder", () => {
  it("cameras as on Import, each camera's recordings in the order they were shot", () => {
    const p = project(
      [
        { id: "c1", recordings: [rec("late", "2026-05-01T23:10:00Z"), rec("early", "2026-05-01T22:00:00Z")] },
        { id: "c2", recordings: [rec("only", "2026-05-01T21:00:00Z")] },
      ],
      // one needing a look stays where the set's order puts it
      { early: { status: "ok", offset_s: 0, nudge_s: 0 }, late: { status: "needs_review", offset_s: 4200, nudge_s: 0 } },
    );
    expect(listOrder(p)).toEqual(["early", "late", "only"]);
  });

  it("without a clock: where each sits on the master; with neither, as imported", () => {
    const sync = { a: { status: "ok", offset_s: 900, nudge_s: 0 }, b: { status: "ok", offset_s: -7, nudge_s: 0 } };
    expect(listOrder(project([{ id: "c1", recordings: [rec("a"), rec("b")] }], sync))).toEqual(["b", "a"]);
    expect(listOrder(project([{ id: "c1", recordings: [rec("a"), rec("b")] }]))).toEqual(["a", "b"]);
    expect(listOrder(project([{ id: "c1", recordings: [rec("a"), rec("b")] }], { a: sync.a }))).toEqual(["a", "b"]);
  });
});

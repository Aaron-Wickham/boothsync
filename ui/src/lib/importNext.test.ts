import { expect, it } from "vitest";
import type { Project } from "../api/types";
import { importNext } from "./importNext";

const ready = (over: Partial<Project> = {}) =>
  ({
    id: "p1",
    master_audio: { path: "/m.wav", duration_s: 600 },
    cameras: [{ id: "c1", label: "Cam 1", recordings: [{ id: "r1", files: ["/a.mp4"], media: [], duration_s: 600, proxy_path: "/p.mp4" }] }],
    sync: { r1: { status: "ok", offset_s: 0, nudge_s: 0, drift_ppm: 0, reasons: [] } },
    ...over,
  }) as unknown as Project;

it("with nothing to check in Sync, a set goes on to Drops and an event to Sets", () => {
  expect(importNext(ready(), [])).toMatchObject({ name: "Drops", path: "drops" });
  expect(importNext(ready({ event: { sets: [] } }), [])).toMatchObject({ name: "Sets", path: "sets" });
});
